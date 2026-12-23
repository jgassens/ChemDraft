import { describe, expect, it } from "vitest";
import type { DocumentPage, MoleculeAtom, MoleculeBond, MoleculeObject } from "@chemdraft/chem-core";
import {
  atomLabelAtPoint, atomLabelInkBoxes, atomLabelPressBoxes, depthCuedLabelScale, nativeAtomHitRadiusPx,
  nativeAtomLabelChargeHitBoxes, nativeAtomLabelPressBoxes, planMoleculeAtomLabels, planPageSvgRender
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
    const label = (atomId: string, x: number) => ({ atomId, atom: { x, y: 0 }, space: { x: x + 10, y: -5, width: 10, height: 10 },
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
