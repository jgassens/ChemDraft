import { describe, expect, it } from "vitest";
import type { DocumentPage, MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import {
  atomLabelAtPoint, atomLabelInkBoxes, atomLabelPressBoxes, depthCuedLabelScale, nativeAtomHitRadiusPx,
  nativeAtomLabelChargeHitBoxes, nativeAtomLabelPressBoxes, nativeDrawnBondLines, nativePointOnDrawnBondInk, nativePointOnDrawnBondLine, planMoleculeAtomLabels, planPageSvgRender, type LayoutBounds
} from "./index";

type Atom = Partial<MoleculeAtom> & Pick<MoleculeAtom, "element" | "x" | "y">;

/** Atoms `a0`, `a1`, ... with a bond from the first to each other one. */
function molecule(atoms: Atom[], style: MoleculeObject["style"] = {}, bond: Partial<MoleculeBond> = {}): MoleculeObject {
  return {
    id: "m", type: "molecule", x: 200, y: 200, width: 200, height: 200, rotation: 0, style,
    atoms: atoms.map((atom, index) => ({ id: `a${index}`, formalCharge: 0, ...atom })),
    bonds: atoms.slice(1).map((_, index) => ({ id: `b${index}`, fromAtomId: "a0", toAtomId: `a${index + 1}`, order: "single", ...bond })),
    structure: "", structureFormat: "smiles", superatoms: [], rGroups: []
  } as unknown as MoleculeObject;
}

const at = (object: MoleculeObject, x: number, y: number) => atomLabelAtPoint(nativeAtomLabelPressBoxes(object), { x, y })?.atomId;

describe("the atom label under a point", () => {
  const leftBond = { element: "C", x: 278, y: 300 };
  const rightBond = { element: "C", x: 322, y: 300 };
  const labels: Array<[string, MoleculeObject]> = [
    ["NH2", molecule([{ element: "N", x: 300, y: 300 }, leftBond])],
    ["H2N", molecule([{ element: "N", x: 300, y: 300 }, rightBond])],
    ["CH3", molecule([{ element: "CH3", x: 300, y: 300, labelLiteral: true }, leftBond])],
    ["SO3H", molecule([{ element: "SO3H", x: 300, y: 300, labelLiteral: true }, leftBond])],
    ["CO2CH2CH3", molecule([{ element: "CO2CH2CH3", x: 300, y: 300, labelLiteral: true }, leftBond])],
    ["NH3+", molecule([{ element: "N", x: 300, y: 300, formalCharge: 1 }, leftBond])]
  ];

  it.each(labels)("%s: every run it draws and the spaces between them are its atom, and nothing else is", (label, object) => {
    const plan = planMoleculeAtomLabels(object).find((candidate) => candidate.atom.id === "a0")!;
    expect(plan.label).toBe(label);
    const ink = atomLabelInkBoxes(plan).map((box) => ({ ...box, x: box.x + plan.anchor.x, y: box.y + plan.anchor.y }));
    const beyondCircle: boolean[] = [];
    for (const box of ink) {
      for (const [along, down] of [[0, 0], [1, 0], [0.5, 0.5], [0, 1], [1, 1]] as const) {
        const point = { x: box.x + box.width * along, y: box.y + box.height * down };
        beyondCircle.push(Math.hypot(point.x - 300, point.y - 300) > nativeAtomHitRadiusPx);
        expect(at(object, point.x, point.y), `${label} at ${point.x}, ${point.y}`).toBe("a0");
      }
    }
    expect(beyondCircle).toContain(true);
    // Along the middle of the line no hole from the first run to the last, over a 2 between two letters either; but
    // none of the corner over a 2 that ends the label.
    const left = Math.min(...ink.map((box) => box.x));
    const right = Math.max(...ink.map((box) => box.x + box.width));
    const last = ink.at(-1)!;
    for (let x = left; x <= last.x; x += 0.1) expect(at(object, x, 299), `${label} at x ${x}`).toBe("a0");
    if (last.y > 299) expect(at(object, right - 1, 299), `${label} over its end`).toBeUndefined();
    // Nor is the strip under the letters beside a hanging 2.
    for (const box of ink.filter((_, index) => plan.layout.runs[index]!.script === "normal")) {
      const x = box.x + box.width / 2;
      expect(at(object, x, box.y + box.height + 1), `${label} under ${x}`).toBeUndefined();
    }
    // Two pixels off its ink on any side is no label.
    const top = Math.min(...ink.map((box) => box.y));
    const bottom = Math.max(...ink.map((box) => box.y + box.height));
    const middle = (left + right) / 2;
    const signTop = nativeAtomLabelChargeHitBoxes(object)[0]?.y ?? top;
    for (const [x, y] of [[left - 2, 300], [right + 2, 300], [middle, Math.min(top, signTop) - 2], [middle, bottom + 2]] as const) {
      expect(at(object, x, y), `${label} off at ${x}, ${y}`).toBeUndefined();
    }
  });

  const typed = (label: string): Atom[] => [{ element: label, x: 300, y: 300, labelLiteral: true }, leftBond];
  const ammonium: Atom[] = [{ element: "N", x: 300, y: 300, formalCharge: 1 }, leftBond];
  const monospace = "Courier New, Courier, monospace", handwriting = "Patrick Hand, cursive";
  it.each<[string, Atom[], string?]>([
    ["N(CH3)2", typed("N(CH3)2")], ["CH2CH2N(CH3)2", typed("CH2CH2N(CH3)2")], ["B(OH)2", typed("B(OH)2")], ["CO2Gly", typed("CO2Gly")],
    ["CO2H", typed("CO2H")], ["NH3+", ammonium], ["13C", typed("13C")],
    ["N(CH3)2", typed("N(CH3)2"), monospace], ["N(CH3)2", typed("N(CH3)2"), handwriting]
  ])("%s: the points that are the label are those of its whole ink, and under a capital they are space (%#)", (label, atoms, atomLabelFontFamily) => {
    const style = atomLabelFontFamily ? { atomLabelFontFamily } : {};
    const object = molecule(atoms, style);
    const [plan] = planMoleculeAtomLabels(object), [plain] = planMoleculeAtomLabels(molecule([{ element: "N", x: 300, y: 300 }, leftBond], style));
    expect(plan!.label).toBe(label);
    const { runs, chargeHitBounds: sign } = plan!.layout;
    const whole = atomLabelInkBoxes(plan!).map((box, index) => (index === runs.length - 1 && sign) || box);
    expect(whole).toHaveLength(runs.length);
    // How far a plain capital, here the N of NH2, reaches below the line its run is set on.
    const [capital] = atomLabelInkBoxes(plain!);
    const reach = capital!.y + capital!.height - plain!.layout.runs[0]!.y;
    const letters = whole.map((box, index) => runs[index]!.script === "normal" ? { ...box, height: Math.min(box.height, runs[index]!.y + reach - box.y) } : box);
    // Between the first run and the last, at the height of the full-size ones.
    const line = whole.filter((_, index) => runs[index]!.script === "normal");
    const [left, right] = [whole[0]!.x + whole[0]!.width, whole.at(-1)!.x];
    const top = Math.min(...line.map((box) => box.y)), bottom = Math.max(...line.map((box) => box.y + box.height));
    const today = [...whole, ...right > left ? [{ x: left, y: top, width: right - left, height: bottom - top }] : []];

    const holds = (boxes: typeof whole, x: number, y: number, by = 0) => boxes.some((box) =>
      x >= box.x - by && x <= box.x + box.width + by && y >= box.y - by && y <= box.y + box.height + by);
    const all = nativeAtomLabelPressBoxes(object), { anchor } = plan!;
    let strip = 0;
    for (let x = Math.min(...whole.map((box) => box.x)) - 1.03; x < Math.max(...whole.map((box) => box.x + box.width)) + 1; x += 0.13) {
      for (let y = -12.03; y < 14; y += 0.13) {
        const hit = atomLabelAtPoint(all, { x: anchor.x + x, y: anchor.y + y });
        // A hair from an edge the test's own rounding could decide.
        if (holds(today, x, y, 0.01) === holds(today, x, y, -0.01)) expect(hit !== undefined, `${x}, ${y}`).toBe(holds(today, x, y));
        if (hit && holds(letters, x, y, 0.02) === holds(letters, x, y, -0.02)) expect(hit.drawn, `${x}, ${y}`).toBe(holds(letters, x, y));
        if (holds(whole, x, y, -0.02) && !holds(letters, x, y, 0.02)) strip += 1;
      }
    }
    // Only a bracket or a hanging y leaves a strip under the capitals beside it.
    if (/[(y]/.test(label)) expect(strip).toBeGreaterThan(50);
    else expect(strip).toBe(0);
  });

  it("the charge sign is its atom by the box the canvas hits it with, and the space it is drawn clear of is not", () => {
    // Four bonds around an N+: the sign stands apart from the letter.
    const object = molecule([
      { element: "N", x: 300, y: 300, formalCharge: 1 }, { element: "C", x: 300, y: 278 }, { element: "C", x: 322, y: 300 },
      { element: "C", x: 300, y: 322 }, { element: "C", x: 278, y: 300 }
    ]);
    const [sign] = nativeAtomLabelChargeHitBoxes(object);
    for (const [along, down] of [[0, 0], [1, 1], [0.5, 0.5]] as const) {
      expect(at(object, sign!.x + sign!.width * along, sign!.y + sign!.height * down)).toBe("a0");
    }
    const [letter] = nativeAtomLabelPressBoxes(object).labels[0]!.letters;
    expect(at(object, sign!.x + sign!.width / 2, letter!.y + letter!.height - 0.5)).toBeUndefined();
  });

  it("scales with the depth cue, as the label is drawn", () => {
    const plain = labels[0]![1];
    const near = molecule([{ element: "N", x: 300, y: 300 }, leftBond], {}, { display: { depthWeight: 1 } } as Partial<MoleculeBond>);
    const [flat, cued] = [plain, near].map((object) => nativeAtomLabelPressBoxes(object).labels[0]!.letters.at(-1)!);
    expect(depthCuedLabelScale(1)).toBeGreaterThan(1);
    expect(cued!.width).toBeCloseTo(flat!.width * depthCuedLabelScale(1), 6);
    const beyond = { x: flat!.x + flat!.width + 0.5, y: flat!.y + flat!.height / 2 };
    expect(at(near, beyond.x, beyond.y)).toBe("a0");
    expect(at(plain, beyond.x, beyond.y)).toBeUndefined();
  });

  it("follows a label placed above its atom or moved off it", () => {
    const above = molecule([{ element: "N", x: 300, y: 300 }, leftBond], { atomLabelPlacement: "above" });
    const [plan] = planMoleculeAtomLabels(above);
    expect(plan!.anchor.y).toBeLessThan(295);
    expect(at(above, plan!.anchor.x + 9, plan!.anchor.y)).toBe("a0");
    const moved = molecule([{ element: "N", x: 300, y: 300, labelOffset: { x: 30, y: 0 } }, leftBond]);
    expect(at(moved, 335, 300)).toBe("a0");
    expect(at(moved, 309, 300)).toBeUndefined();
  });

  it("leaves out a label's padding, also where the letters' ink is unknown", () => {
    const atoms: Atom[] = [{ element: "N", x: 300, y: 300 }, leftBond];
    const letters = (style: MoleculeObject["style"]) => nativeAtomLabelPressBoxes(molecule(atoms, style)).labels[0]!.letters;
    for (const atomLabelFontFamily of ["Arial, Helvetica, sans-serif", "Times New Roman"]) {
      const bare = letters({ atomLabelFontFamily, atomLabelPaddingPx: 0 });
      const padded = letters({ atomLabelFontFamily, atomLabelPaddingPx: 8 });
      // The letters and the 2 under them, each its own box.
      expect(bare).toHaveLength(2);
      expect(bare[1]!.y).toBeGreaterThan(bare[0]!.y);
      expect(padded).toEqual(bare);
    }
  });

  it("where two labels overlap, a drawn letter before a space, then the nearer center, then the one in front", () => {
    // Letters 20 px long with 10 px between them.
    const label = (atomId: string, x: number) => ({ atomId, atom: { x, y: 0 }, space: [{ x: x + 10, y: -5, width: 10, height: 10 }],
      letters: [{ x: x - 10, y: -5, width: 20, height: 10 }, { x: x + 20, y: -5, width: 20, height: 10 }] });
    const boxes = atomLabelPressBoxes([label("left", 0), label("right", 25)]);
    expect(atomLabelAtPoint(boxes, { x: 14, y: 0 })).toEqual({ atomId: "left", distance: 14, drawn: false });
    expect(atomLabelAtPoint(boxes, { x: 16, y: 0 })).toEqual({ atomId: "right", distance: 9, drawn: true });
    expect(atomLabelAtPoint(boxes, { x: 38, y: 0 })).toEqual({ atomId: "left", distance: 38, drawn: true });
    expect(atomLabelAtPoint(boxes, { x: 24, y: 0 })?.atomId).toBe("right");
    // One the caller leaves out hides nothing.
    expect(atomLabelAtPoint(boxes, { x: 24, y: 0 }, ({ x }) => x !== 25)).toEqual({ atomId: "left", distance: 24, drawn: true });
    expect(atomLabelAtPoint(atomLabelPressBoxes([label("back", 0), label("front", 0)]), { x: 5, y: 0 })?.atomId).toBe("front");
  });

  it("a molecule that draws no label has none under any point", () => {
    const object = molecule([{ element: "C", x: 300, y: 300 }, leftBond]);
    expect(nativeAtomLabelPressBoxes(object).bounds).toBeUndefined();
    expect(at(object, 300, 300)).toBeUndefined();
  });

  it("reads the boxes the canvas render left, and keeps them for as long as the molecule is unchanged", () => {
    const render = (object: MoleculeObject) => planPageSvgRender({
      id: "page", width: 792, height: 612, objects: [object], crossings: []
    } as unknown as DocumentPage);
    const lazy = labels[0]![1];
    const rendered = { ...lazy };
    render(rendered);
    const boxes = nativeAtomLabelPressBoxes(rendered);
    expect(boxes).toEqual(nativeAtomLabelPressBoxes(lazy));
    expect(nativeAtomLabelPressBoxes(rendered)).toBe(boxes);
    // Nothing is laid out for a press: a molecule whose atoms can no longer be read still answers.
    const sealed = { ...lazy };
    render(sealed);
    Object.defineProperty(sealed, "atoms", { get: () => { throw new Error("laid out again"); } });
    expect(at(sealed, 312, 304)).toBe("a0");
  });
});

// An element label among two or more bonds can write its hydrogens on a line of their own, below or above the element
// (`AtomLabelAnchor.hydrogens`, `hydrogenSideAnchor`). Its two lines are read as lines are: what lies between them is a
// box of its own, as wide as the two letters that face each other, and the blank beside either letter is the page's.
describe("a label with its hydrogens on a line of its own", () => {
  const handwriting = "Patrick Hand, cursive";
  /** An N with a carbon up to either side of it, so that its H goes below it; `above`: the carbons below, the H above. */
  const nitrogen = (hydrogens: "below" | "above", extra: Partial<MoleculeAtom> = {}): Atom[] => {
    const y = hydrogens === "below" ? 289 : 311;
    return [{ element: "N", x: 300, y: 300, ...extra }, { element: "C", x: 281, y }, { element: "C", x: 319, y }];
  };

  interface Box { left: number; right: number; top: number; bottom: number }
  const onPage = (plan: ReturnType<typeof planMoleculeAtomLabels>[number], { x, y, width, height }: LayoutBounds): Box =>
    ({ left: plan.anchor.x + x, right: plan.anchor.x + x + width, top: plan.anchor.y + y, bottom: plan.anchor.y + y + height });
  const holds = (box: Box, x: number, y: number, by = 0) => x >= box.left - by && x <= box.right + by && y >= box.top - by && y <= box.bottom + by;

  /** The label of the molecule's N as it is drawn: the ink of each run, the sign's box, and the boxes the press reads. */
  function read(atoms: Atom[], hydrogens: "below" | "above", style: MoleculeObject["style"] = {}, bond: Partial<MoleculeBond> = {}) {
    const object = molecule(atoms, style, bond);
    const [plan] = planMoleculeAtomLabels(object);
    expect(plan!.labelAnchor?.hydrogens, plan!.label).toBe(hydrogens);
    const { runs, chargeHitBounds } = plan!.layout;
    const ink = atomLabelInkBoxes(plan!).map((box) => onPage(plan!, box));
    const sign = chargeHitBounds && onPage(plan!, chargeHitBounds);
    const run = (text: string) => runs.findIndex((candidate) => candidate.text === text);
    // A mass number is the one superscript that is not the sign.
    const massRun = runs.findIndex((candidate) => candidate.script === "superscript" && candidate.text !== "+");
    const boxes = nativeAtomLabelPressBoxes(object);
    return {
      object, plan: plan!, runs, ink, sign, boxes, label: boxes.labels[0]!, element: ink[run("N")]!, hydrogen: ink[run("H")]!,
      count: run("2") < 0 ? undefined : ink[run("2")], mass: massRun < 0 ? undefined : ink[massRun],
      hit: (x: number, y: number) => atomLabelAtPoint(boxes, { x, y }),
      whole: sign ? [...ink.slice(0, -1), sign] : ink
    };
  }
  const round = (box: LayoutBounds | undefined) => box && { x: Math.round(box.x * 100) / 100, y: Math.round(box.y * 100) / 100,
    width: Math.round(box.width * 100) / 100, height: Math.round(box.height * 100) / 100 };

  it.each([
    ["NH", "below", nitrogen("below"), { x: 294.58, y: 305.7, width: 10.83, height: 0.9 }],
    ["NH", "above", nitrogen("above"), { x: 294.58, y: 293.1, width: 10.83, height: 0.9 }],
    // A counted line above stands higher, so that its count does not hang beside the element's shoulder.
    ["NH2+", "below", nitrogen("below", { formalCharge: 1 }), { x: 294.58, y: 305.7, width: 10.83, height: 0.9 }],
    ["NH2+", "above", nitrogen("above", { formalCharge: 1 }), { x: 294.58, y: 290.4, width: 10.83, height: 3.6 }]
  ] as const)("%s with its H %s: the gap is from the element's ink to the H's, across the width of the two", (label, hydrogens, atoms, expected) => {
    const { plan, element, hydrogen, label: box, boxes } = read([...atoms], hydrogens);
    expect(plan.label).toBe(label);
    // 15 px letters, 11.7 px of ink each: the gap is what the two lines leave between them.
    expect(round(box.gap)).toEqual(expected);
    const [upper, lower] = hydrogens === "below" ? [element, hydrogen] : [hydrogen, element];
    expect(box.gap!.x).toBeCloseTo(element.left, 9);
    expect(box.gap!.width).toBeCloseTo(element.right - element.left, 9);
    expect(box.gap!.y).toBeCloseTo(upper.bottom, 9);
    expect(box.gap!.y + box.gap!.height).toBeCloseTo(lower.top, 9);
    // The bounds hold both lines and the gap alike, so a point between them is looked up at all.
    expect(boxes.bounds!.y).toBeLessThanOrEqual(upper.top);
    expect(boxes.bounds!.y + boxes.bounds!.height).toBeGreaterThanOrEqual(lower.bottom);
    // No box runs round both lines: what the label holds beyond its runs and the gap is at the height of one line.
    for (const blank of box.space ?? []) expect(blank.height).toBeLessThanOrEqual(element.bottom - element.top + 1e-9);
  });

  it.each([
    ["NH", "below", nitrogen("below")], ["NH", "above", nitrogen("above")],
    ["NH2+", "below", nitrogen("below", { formalCharge: 1 })], ["NH2+", "above", nitrogen("above", { formalCharge: 1 })],
    ["15NH", "below", nitrogen("below", { isotope: 15 })], ["15NH", "above", nitrogen("above", { isotope: 15 })]
  ] as const)("%s with its H %s: the element, the H, its count and the gap are its atom; the page beside either letter is not", (label, hydrogens, atoms) => {
    const { plan, element, hydrogen, count, sign, label: box, hit, whole } = read([...atoms], hydrogens);
    expect(plan.label).toBe(label);
    const middle = (letter: Box) => ({ x: (letter.left + letter.right) / 2, y: (letter.top + letter.bottom) / 2 });
    const gapMiddle = { x: box.gap!.x + box.gap!.width / 2, y: box.gap!.y + box.gap!.height / 2 };
    expect(hit(middle(element).x, middle(element).y)).toMatchObject({ atomId: "a0", drawn: true });
    expect(hit(middle(hydrogen).x, middle(hydrogen).y)).toMatchObject({ atomId: "a0", drawn: true });
    expect(hit(gapMiddle.x, gapMiddle.y)).toMatchObject({ atomId: "a0", drawn: false });
    for (const part of [count, sign]) if (part) expect(hit(middle(part).x, middle(part).y)).toMatchObject({ atomId: "a0", drawn: true });
    // The blank 2 px to either side of each letter, where no other run is.
    let beside = 0;
    for (const letter of [element, hydrogen]) {
      for (const x of [letter.left - 2, letter.right + 2]) {
        const y = middle(letter).y;
        if (whole.some((run) => holds(run, x, y, 0.5))) continue;
        beside += 1;
        expect(hit(x, y), `${label} at ${x - plan.anchor.x}, ${y - plan.anchor.y}`).toBeUndefined();
      }
    }
    expect(beside).toBeGreaterThanOrEqual(2);
    // And past the far edge of each line, and of the gap, the page.
    expect(hit(middle(element).x, Math.min(element.top, hydrogen.top) - 2)).toBeUndefined();
    expect(hit(middle(element).x, Math.max(element.bottom, hydrogen.bottom) + 2)).toBeUndefined();
  });

  it("a label typed with the same letters is pressed on the same boxes, its H below, above, or on either side", () => {
    const places = new Set<string>();
    for (const [text, charge, keyedCharge] of [["NH", 0, 0], ["HN", 0, 0], ["NH2", 1, 1], ["NH2+", 0, 1]] as const) {
      for (let turn = 0; turn < 360; turn += 15) {
        const neighbors = [turn, turn + 120].map((degrees) => ({ element: "C",
          x: 300 + 22 * Math.cos(degrees * Math.PI / 180), y: 300 - 22 * Math.sin(degrees * Math.PI / 180) }));
        const keyed = molecule([{ element: "N", x: 300, y: 300, formalCharge: keyedCharge }, ...neighbors]);
        const typed = molecule([{ element: text, x: 300, y: 300, formalCharge: charge, labelLiteral: true }, ...neighbors]);
        expect(nativeAtomLabelPressBoxes(typed), `${text} at ${turn}`).toEqual(nativeAtomLabelPressBoxes(keyed));
        expect(nativeAtomLabelChargeHitBoxes(typed), `${text} at ${turn}`).toEqual(nativeAtomLabelChargeHitBoxes(keyed));
        const anchor = planMoleculeAtomLabels(typed)[0]!.labelAnchor;
        places.add(anchor ? anchor.hydrogens ?? "right" : "centered");
        // Two lines have the gap between them, and a sign beside moved hydrogens is pressed on its ink.
        const [box] = nativeAtomLabelPressBoxes(typed).labels;
        expect(box!.gap !== undefined).toBe(anchor?.hydrogens === "below" || anchor?.hydrogens === "above");
        expect(box!.signInk !== undefined).toBe(anchor !== undefined && keyedCharge === 1);
      }
    }
    expect([...places].sort()).toEqual(["above", "below", "centered", "left", "right"]);
  });

  const fixtures: Array<[string, Atom[], "below" | "above", MoleculeObject["style"]?]> = [
    ["NH below", nitrogen("below"), "below"], ["NH above", nitrogen("above"), "above"],
    ["NH2+ below", nitrogen("below", { formalCharge: 1 }), "below"], ["NH2+ above", nitrogen("above", { formalCharge: 1 }), "above"],
    ["15NH below", nitrogen("below", { isotope: 15 }), "below"], ["15NH above", nitrogen("above", { isotope: 15 }), "above"],
    ["NH below, courier", nitrogen("below"), "below", { atomLabelFontFamily: "Courier New, Courier, monospace" }],
    ["15NH above, courier", nitrogen("above", { isotope: 15 }), "above", { atomLabelFontFamily: "Courier New, Courier, monospace" }],
    ["NH below, handwriting", nitrogen("below"), "below", { atomLabelFontFamily: handwriting }],
    ["NH2+ below, handwriting", nitrogen("below", { formalCharge: 1 }), "below", { atomLabelFontFamily: handwriting }],
    ["NH2+ above, handwriting", nitrogen("above", { formalCharge: 1 }), "above", { atomLabelFontFamily: handwriting }],
    ["15NH below, handwriting", nitrogen("below", { isotope: 15 }), "below", { atomLabelFontFamily: handwriting }],
    ["15NH above, handwriting", nitrogen("above", { isotope: 15 }), "above", { atomLabelFontFamily: handwriting }]
  ];
  it.each(fixtures)("%s: every point is the label's exactly where a run, the gap, or the blank of one line is", (_name, atoms, hydrogens, style) => {
    const { plan, ink, sign, runs, element, hydrogen, hit, whole } = read(atoms, hydrogens, style);
    const [upper, lower] = hydrogens === "below" ? [element, hydrogen] : [hydrogen, element];
    const gap: Box = { left: Math.max(upper.left, lower.left), right: Math.min(upper.right, lower.right), top: upper.bottom, bottom: lower.top };
    // The blank of a line: from its first run's right edge to its last run's left, or the sign's where that stands level
    // with the line and a hair after it. A mass number and the element make up the element's line, the H and its count the H's.
    const split = runs.findIndex((run) => run.text === "H"), end = sign ? runs.length - 1 : runs.length;
    const rows = [Array.from({ length: split }, (_, index) => index), Array.from({ length: end - split }, (_, index) => split + index)];
    const blanks = rows.flatMap((row): Box[] => {
      const first = ink[row[0]!]!, last = ink[row[row.length - 1]!]!;
      const full = row.filter((index) => runs[index]!.script === "normal").map((index) => ink[index]!);
      const [top, bottom] = [Math.min(...full.map((box) => box.top)), Math.max(...full.map((box) => box.bottom))];
      const level = sign !== undefined && (sign.top + sign.bottom) / 2 >= top && (sign.top + sign.bottom) / 2 <= bottom;
      const stop = level && sign!.left - last.right < plan.fontSizePx * 0.1 ? Math.max(last.left, sign!.left) : last.left;
      return stop > first.right ? [{ left: first.right, right: stop, top, bottom }] : [];
    });
    const label = [...whole, gap, ...blanks];
    const anyHolds = (boxes: Box[], x: number, y: number, by = 0) => boxes.some((candidate) => holds(candidate, x, y, by));
    const [left, right] = [Math.min(...whole.map((run) => run.left)) - 1.03, Math.max(...whole.map((run) => run.right)) + 1];
    const [top, bottom] = [Math.min(...whole.map((run) => run.top)) - 2.03, Math.max(...whole.map((run) => run.bottom)) + 2];
    let inGap = 0, inBlank = 0, drawnChecked = 0;
    for (let x = left; x < right; x += 0.1) {
      for (let y = top; y < bottom; y += 0.1) {
        const found = hit(x, y);
        // A hair from an edge the test's own rounding could decide.
        if (anyHolds(label, x, y, 0.01) === anyHolds(label, x, y, -0.01)) expect(found !== undefined, `${x}, ${y}`).toBe(anyHolds(label, x, y));
        if (found && anyHolds(whole, x, y, 0.02) === anyHolds(whole, x, y, -0.02)) {
          expect(found.drawn, `${x}, ${y}`).toBe(anyHolds(whole, x, y));
          drawnChecked += 1;
        }
        if (found && anyHolds([gap], x, y, -0.02) && !anyHolds(whole, x, y, 0.02)) inGap += 1;
        if (found && anyHolds(blanks, x, y, -0.02) && !anyHolds(whole, x, y, 0.02)) inBlank += 1;
      }
    }
    expect(inGap).toBeGreaterThan(0);
    expect(drawnChecked).toBeGreaterThan(100);
    // Where a blank is wider than a step of the scan.
    if (blanks.some((blank) => blank.right - blank.left > 0.5)) expect(inBlank).toBeGreaterThan(0);
  });

  it("a mass number's own blank lies on the element's line alone, as the blank beside the H is the page's", () => {
    for (const hydrogens of ["below", "above"] as const) {
      const { element, hydrogen, mass, label: box, hit } = read(nitrogen(hydrogens, { isotope: 15 }), hydrogens, { atomLabelFontFamily: handwriting });
      // The 15 ends 1.47 px before the N: there the label is its atom's, level with the N and with the N alone.
      expect(mass!.right).toBeLessThan(element.left);
      expect(box.space).toHaveLength(1);
      const [blank] = box.space!;
      expect(blank!.x).toBeCloseTo(mass!.right, 9);
      expect(blank!.x + blank!.width).toBeCloseTo(element.left, 9);
      expect(blank!.y).toBeCloseTo(element.top, 9);
      expect(blank!.y + blank!.height).toBeCloseTo(element.bottom, 9);
      const x = (mass!.right + element.left) / 2;
      expect(hit(x, (element.top + element.bottom) / 2)).toMatchObject({ atomId: "a0", drawn: false });
      // The same x on the H's line is blank page: the H starts where the N does, to the right of it.
      expect(hit(x, (hydrogen.top + hydrogen.bottom) / 2)).toBeUndefined();
      expect(x).toBeLessThan(hydrogen.left);
    }
  });

  it("a sign a hair from the N, with a count beside the H, leaves the blank beside the H to the page", () => {
    // Handwritten, the 2 stands under the sign: a box from the N to the sign round both lines held what lies beside the H.
    const { element, hydrogen, count, sign, label: box, hit } = read(nitrogen("below", { formalCharge: 1 }), "below", { atomLabelFontFamily: handwriting });
    const x = (element.right + sign!.left) / 2, y = (hydrogen.top + hydrogen.bottom) / 2;
    expect(sign!.left - element.right).toBeGreaterThan(0);
    expect(x).toBeGreaterThan(hydrogen.right);
    expect(x).toBeLessThan(count!.left + 1);
    expect(count!.top).toBeGreaterThan(y);
    expect(hit(x, y)).toBeUndefined();
    // Each blank the label holds beside its letters lies on one line: here the H's alone has one, between it and its count.
    const lineOf = (blank: LayoutBounds) => [element, hydrogen].find((letter) => blank.y >= letter.top - 1e-9 && blank.y + blank.height <= letter.bottom + 1e-9);
    expect(box.space!.map(lineOf)).toEqual([hydrogen]);
  });

  // The mass number's blank, or the hair before a sign, took the one place there was: a point between the H and its 2 was the page's.
  it.each([
    // Above, the sign stands clear of the bonds and not a hair from the N: one blank, the H's, kept as it was.
    ["NH2+ in 24 px Courier", ["below"], { formalCharge: 1 }, { atomLabelFontFamily: "Courier New, Courier, monospace", atomLabelFontSizePx: 24 }],
    ["15NH2+ in 24 px Courier", ["below", "above"], { formalCharge: 1, isotope: 15 }, { atomLabelFontFamily: "Courier New, Courier, monospace", atomLabelFontSizePx: 24 }],
    ["15NH2+, handwritten", ["below", "above"], { formalCharge: 1, isotope: 15 }, { atomLabelFontFamily: handwriting }]
  ] as const)("%s: each of the two lines keeps its own blank", (_name, sides, extra, style) => {
    for (const hydrogens of sides) {
      const y = hydrogens === "below" ? 284.444 : 315.556;
      const { element, hydrogen, count, mass, sign, label: box, hit } = read(
        [{ element: "N", x: 300, y: 300, ...extra }, { element: "C", x: 284.444, y }, { element: "C", x: 315.556, y }], hydrogens, style);
      expect(box.space, hydrogens).toHaveLength(2);
      const middle = (letter: Box) => (letter.top + letter.bottom) / 2;
      // Between the H and its count, half way down the H.
      expect(count!.left).toBeGreaterThan(hydrogen.right);
      expect(hit((hydrogen.right + count!.left) / 2, middle(hydrogen)), hydrogens).toEqual({ atomId: "a0", drawn: false, distance: expect.any(Number) });
      // Between the mass number and the N, or the N and its sign.
      const [from, to] = mass ? [mass.right, element.left] : [element.right, sign!.left];
      expect(to).toBeGreaterThan(from);
      expect(hit((from + to) / 2, middle(element)), hydrogens).toEqual({ atomId: "a0", drawn: false, distance: expect.any(Number) });
    }
  });

  it("scales with the depth cue about the label's anchor, as the label is drawn", () => {
    const flat = read(nitrogen("below"), "below");
    const near = read(nitrogen("below"), "below", {}, { display: { depthWeight: 1 } } as Partial<MoleculeBond>);
    const scale = depthCuedLabelScale(1), { x, y } = flat.plan.anchor;
    expect(scale).toBeGreaterThan(1);
    expect(near.label.gap!.width).toBeCloseTo(flat.label.gap!.width * scale, 9);
    expect(near.label.gap!.height).toBeCloseTo(flat.label.gap!.height * scale, 9);
    expect(near.label.gap!.x).toBeCloseTo(x + (flat.label.gap!.x - x) * scale, 9);
    expect(near.label.gap!.y).toBeCloseTo(y + (flat.label.gap!.y - y) * scale, 9);
  });

  it("has no gap where the ink is unknown and the runs' boxes overlap, and the point between the lines is a letter's then", () => {
    const { label: box, hit } = read(nitrogen("below"), "below", { atomLabelFontFamily: "Times New Roman" });
    const [element, hydrogen] = box.letters;
    expect(box.gap).toBeUndefined();
    expect(element!.y + element!.height).toBeGreaterThan(hydrogen!.y);
    expect(hit(300, (element!.y + element!.height + hydrogen!.y) / 2)).toMatchObject({ atomId: "a0", drawn: true });
  });

  it("a one-line label has no gap, nor does one whose hydrogens stand beside the element", () => {
    const centered = molecule([{ element: "N", x: 300, y: 300 }, { element: "C", x: 278, y: 300 }]);
    expect(nativeAtomLabelPressBoxes(centered).labels[0]!.gap).toBeUndefined();
    const left = molecule([{ element: "N", x: 300, y: 300 }, { element: "C", x: 322, y: 290 }, { element: "C", x: 322, y: 310 }]);
    const [plan] = planMoleculeAtomLabels(left);
    expect(plan!.labelAnchor?.hydrogens).toBe("left");
    expect(nativeAtomLabelPressBoxes(left).labels[0]!.gap).toBeUndefined();
  });

  it("a gap is space: a drawn letter of another label wins over it, and the nearer center decides between two", () => {
    const lines = (atomId: string, x: number) => ({ atomId, atom: { x, y: 0 },
      letters: [{ x: x - 5, y: -6, width: 10, height: 10 }, { x: x - 5, y: 6, width: 10, height: 10 }], gap: { x: x - 5, y: 4, width: 10, height: 2 } });
    const boxes = atomLabelPressBoxes([lines("left", 0), lines("right", 8)]);
    // 3 px from the left atom's center and 5 from the right's, in both gaps: the nearer one.
    expect(atomLabelAtPoint(boxes, { x: 3, y: 5 })).toEqual({ atomId: "left", distance: Math.hypot(3, 5), drawn: false });
    expect(atomLabelAtPoint(boxes, { x: 11, y: 5 })).toEqual({ atomId: "right", distance: Math.hypot(3, 5), drawn: false });
    // In a wider gap of the left one, on none of its letters, and on a letter of the right one, whose center is farther:
    // the letter wins all the same, whichever label is in front.
    const apart = { atomId: "left", atom: { x: 0, y: 0 }, gap: { x: -5, y: 4, width: 10, height: 6 },
      letters: [{ x: -5, y: -6, width: 10, height: 10 }, { x: -5, y: 10, width: 10, height: 10 }] };
    const point = { x: 3.5, y: 7 };
    expect(atomLabelAtPoint(atomLabelPressBoxes([apart]), point)).toEqual({ atomId: "left", distance: Math.hypot(3.5, 7), drawn: false });
    for (const order of [[apart, lines("right", 8)], [lines("right", 8), apart]]) {
      expect(atomLabelAtPoint(atomLabelPressBoxes(order), point)).toEqual({ atomId: "right", distance: Math.hypot(4.5, 7), drawn: true });
    }
    // Outside every box nothing is held, the gap's neighborhood included.
    expect(atomLabelAtPoint(boxes, { x: 0, y: 4 - 0.1 })).toMatchObject({ drawn: true });
    expect(atomLabelAtPoint(boxes, { x: -6, y: 5 })).toBeUndefined();
  });
});

// Labels are painted far to near by their depth weight (`orderedAtomLabels` in index.ts), the nearer one last, so the one
// a press reads at a point both cover is the one drawn over the other, whatever order the atoms are listed in.
describe("two labels that the depth cue stacks on one anchor", () => {
  /** `near` and `far` stand on the same spot, each with a bond of its own to a carbon to the right; the nearer is listed first. */
  const stacked = (order: "near-first" | "far-first") => {
    const atoms = [
      { id: "near", element: "OCH3", x: 300, y: 300, labelLiteral: true }, { id: "c1", element: "C", x: 344, y: 300 },
      { id: "far", element: "OCH3", x: 300, y: 300, labelLiteral: true }, { id: "c2", element: "C", x: 344, y: 300 }
    ].map((atom) => ({ formalCharge: 0, ...atom }));
    const bonds = [
      { id: "b1", fromAtomId: "near", toAtomId: "c1", order: "single", display: { depthWeight: 1 } },
      { id: "b2", fromAtomId: "far", toAtomId: "c2", order: "single", display: { depthWeight: 0 } }
    ];
    const listed = order === "near-first" ? [0, 1, 2, 3] : [2, 3, 0, 1];
    return {
      id: "m", type: "molecule", x: 200, y: 200, width: 200, height: 200, rotation: 0, style: {},
      atoms: listed.map((index) => atoms[index]!), bonds: order === "near-first" ? bonds : [bonds[1]!, bonds[0]!],
      structure: "", structureFormat: "smiles", superatoms: [], rGroups: []
    } as unknown as MoleculeObject;
  };

  it.each(["near-first", "far-first"] as const)("the nearer label is the one a press reads, atoms listed %s", (order) => {
    const object = stacked(order);
    const boxes = nativeAtomLabelPressBoxes(object);
    const lookup = (id: string) => boxes.labels.find((label) => label.atomId === id)!;
    // The last letter of the smaller (farther) label lies inside the bigger one too: both labels hold the point.
    const letter = lookup("far").letters.at(-1)!;
    const point = { x: letter.x + letter.width / 2, y: letter.y + letter.height / 2 };
    for (const id of ["near", "far"]) {
      expect(atomLabelAtPoint({ ...boxes, labels: [lookup(id)] }, point)?.atomId, `${id} holds the point`).toBe(id);
    }
    expect(atomLabelAtPoint(boxes, point)?.atomId).toBe("near");
    // The boxes are in paint order, the nearer last.
    expect(boxes.labels.map((label) => label.atomId)).toEqual(["far", "near"]);
  });

  it("a nearer label beats a farther one whose center is nearer the point", () => {
    const label = (atomId: string, x: number, depth?: number) => ({ atomId, atom: { x, y: 0 }, depth,
      letters: [{ x: x - 10, y: -5, width: 20, height: 10 }] });
    const boxes = atomLabelPressBoxes([label("front", 4, 1), label("back", 0, 0)]);
    expect(atomLabelAtPoint(boxes, { x: 1, y: 0 })?.atomId).toBe("front");
    // Without a depth cue it is the nearer center, as before.
    expect(atomLabelAtPoint(atomLabelPressBoxes([label("a", 4), label("b", 0)]), { x: 1, y: 0 })?.atomId).toBe("b");
  });
});

describe("the ink of a bond a label cuts short", () => {
  const object = molecule([{ element: "N", x: 300, y: 300 }, { element: "C", x: 344, y: 300 }]);

  it("ends square where the label cuts it: the line's own tolerance reaches past, the ink does not", () => {
    let first: number | undefined;
    for (let x = 300; x <= 344 && first === undefined; x += 0.05) if (nativePointOnDrawnBondInk(object, "b0", { x, y: 300 })) first = x;
    expect(first).toBeGreaterThan(305);
    // Just before the cut end, on the axis: within the line tolerance (a stroke's half width, 1 px at least) but past the ink.
    const before = { x: first! - 0.5, y: 300 };
    expect(nativePointOnDrawnBondLine(object, "b0", before)).toBe(true);
    expect(nativePointOnDrawnBondInk(object, "b0", before)).toBe(false);
    // Along the line and across it, within the stroke, the two agree; beyond the stroke neither holds.
    expect(nativePointOnDrawnBondInk(object, "b0", { x: first! + 10, y: 300.5 })).toBe(true);
    expect(nativePointOnDrawnBondInk(object, "b0", { x: first! + 10, y: 303 })).toBe(false);
    expect(nativePointOnDrawnBondInk(object, "b0", { x: 344.5, y: 300 })).toBe(false);
    expect(nativePointOnDrawnBondInk(object, "nope", { x: first! + 10, y: 300 })).toBe(false);
  });

  it("gives the lines it measures: the stretch the label leaves, with the half width that counts as on it", () => {
    const lines = nativeDrawnBondLines(object, "b0");
    expect(lines).toHaveLength(1);
    const [line] = lines;
    // From the N's label to the bare C end; the label cuts the start short, the bare end stays at the atom.
    expect(line!.from.x).toBeGreaterThan(305);
    expect(line!.to).toEqual({ x: 344, y: 300 });
    expect(line!.halfWidth).toBeGreaterThanOrEqual(1);
    expect(nativePointOnDrawnBondLine(object, "b0", { x: (line!.from.x + line!.to.x) / 2, y: 300 })).toBe(true);
    expect(nativeDrawnBondLines(object, "nope")).toEqual([]);
  });
});
