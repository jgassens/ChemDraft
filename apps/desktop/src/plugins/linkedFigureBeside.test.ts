import { annotationLabelBoxesOverlap, type AnnotationLabelBox } from "@chemdraft/layout-engine";
import { describe, expect, it } from "vitest";

import { layoutStructure, structureFrame, structureLayoutWidth, type AtomShiftLabelPart, type StructureLayoutOptions } from "./linkedFigureStructure";
import { structureOf } from "./nmrLookFixtures";

/**
 * The shift labels of the NMR Prediction window's structure on real molecules: where they stand, and that they touch
 * nothing. The shifts are layout fixtures.
 */
/** Whether any point of a line, taken every quarter pixel, lies in the box. */
function lineMeets(line: { x1: number; y1: number; x2: number; y2: number }, box: AnnotationLabelBox): boolean {
  const steps = Math.ceil(Math.hypot(line.x2 - line.x1, line.y2 - line.y1) * 4) + 1;
  return Array.from({ length: steps + 1 }, (_, step) => step / steps).some((part) => {
    const x = line.x1 + (line.x2 - line.x1) * part, y = line.y1 + (line.y2 - line.y1) * part;
    return x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;
  });
}
const OPTIONS: StructureLayoutOptions = { fontSize: 16, shiftFontSize: 15.5, allowUpright: true, besideAtoms: true };
const carbons = (smiles: string, element = "C"): number[] => structureOf(smiles).atoms.filter((atom) => atom.element === element).map((atom) => atom.index);
const each = (smiles: string, element?: string): [number, string][] => carbons(smiles, element).map((index, position) => [index, (145.78 - position * 2.2).toFixed(2)]);
const QUININE = "COc1ccc2nccc(C(O)C3CC4CCN3CC4C=C)c2c1";
const PHOSPHINE = "FC(F)(F)c1ccc(cc1)P(c1ccccc1)c1ccccc1";
const OLEATE = "CCCCCCCC/C=C\\CCCCCCCC(=O)O[C@H]1CC[C@@]2(C)C(=CC[C@H]3[C@@H]4CC[C@H]([C@H](C)CCCC(C)C)[C@@]4(C)CC[C@@H]32)C1";
const MOLECULES: Record<string, { smiles: string; labels: [number, string][]; hydrogens?: [number, number][] }> = {
  "2-butanol 1H": { smiles: "CC(O)CC", labels: [[0, "1.15"], [1, "3.64"], [2, "4.2 est."], [3, "1.52 / 1.32 est."], [4, "0.95"]], hydrogens: [[2, 1]] },
  "2-butanol 13C": { smiles: "CC(O)CC", labels: [[0, "23.27"], [1, "68.85"], [3, "32.00"], [4, "9.73"]], hydrogens: [[2, 1]] },
  "quinine 13C": { smiles: QUININE, labels: each(QUININE), hydrogens: [[11, 1]] },
  "penicillin G 1H": {
    smiles: "CC1(C)SC2C(NC(=O)Cc3ccccc3)C(=O)N2C1C(=O)O", hydrogens: [[6, 1], [22, 1]],
    labels: [[0, "1.50"], [2, "1.50"], [4, "4.51"], [5, "4.58"], [6, "8.2 est."], [9, "3.59"], [11, "7.22"], [12, "7.30"], [13, "7.28"], [14, "7.30"], [15, "7.22"], [19, "3.48"], [22, "12.0 est."]]
  },
  "triphenylphosphine 31P": { smiles: "c1ccccc1P(c1ccccc1)c1ccccc1", labels: each("c1ccccc1P(c1ccccc1)c1ccccc1", "P") },
  "4-(diphenylphosphino)benzotrifluoride 13C": { smiles: PHOSPHINE, labels: each(PHOSPHINE) },
  "4-(diphenylphosphino)benzotrifluoride 19F": { smiles: PHOSPHINE, labels: carbons(PHOSPHINE, "F").map((index) => [index, "-62.95"]) },
  "cholesteryl oleate 13C": { smiles: OLEATE, labels: each(OLEATE) }
};

function lay(name: string, width: number, extra: StructureLayoutOptions = {}) {
  const { smiles, labels, hydrogens } = MOLECULES[name]!;
  const structure = structureOf(smiles);
  const shifts = new Map(labels.map(([index, label]): [number, AtomShiftLabelPart[]] => [index, [{ label, variant: "primary" }]]));
  const options = { ...OPTIONS, hydrogens: new Map(hydrogens ?? []), ...extra };
  const layout = layoutStructure(structure, shifts, false, structureLayoutWidth(structure, shifts, width, options), options);
  return { layout, frame: structureFrame(layout, width), labels: [...layout.labelByIndex.values()], count: labels.length };
}

/** Widths of the structure's room: windows of 300 and 400 px, a wide window's right side, and Full size. */
const WIDTHS = [262, 362, 420, 640];

describe("the shift labels of the NMR look on real molecules", () => {
  it.each(Object.keys(MOLECULES).flatMap((name) => WIDTHS.map((width) => ({ name, width }))))("touch no bond, letter or other label: $name at $width px", ({ name, width }) => {
    const { layout, frame, labels, count } = lay(name, width);
    expect(labels).toHaveLength(count);
    labels.forEach((label, position) => {
      for (const other of labels.slice(position + 1)) expect(annotationLabelBoxesOverlap(label, other), `${label.text}/${other.text}`).toBe(false);
      for (const line of layout.bonds.flatMap((bond) => bond.lines)) {
        expect(lineMeets(line, label), label.text).toBe(false);
      }
      for (const atom of layout.atoms) {
        if (atom.element === "C") continue;
        const half = 5;
        const letter = { x: atom.sx + (atom.hetero?.left ?? -half), y: atom.sy - 6, width: (atom.hetero?.right ?? half) - (atom.hetero?.left ?? -half), height: 12 };
        expect(annotationLabelBoxesOverlap(label, letter), `${label.text}/${atom.element}`).toBe(false);
      }
      // Nothing is cut off or needs sideways scrolling.
      expect(label.x).toBeGreaterThanOrEqual(frame.x - 1e-6);
      expect(label.x + label.width).toBeLessThanOrEqual(frame.x + frame.width + 1e-6);
      expect(label.y).toBeGreaterThanOrEqual(frame.y);
      expect(label.y + label.height).toBeLessThanOrEqual(frame.y + frame.height);
    });
    if (frame.width > width) expect(name).toBe("cholesteryl oleate 13C");
  });

  it.each(["2-butanol 1H", "2-butanol 13C", "penicillin G 1H", "triphenylphosphine 31P", "4-(diphenylphosphino)benzotrifluoride 19F"].flatMap((name) => WIDTHS.map((width) => ({ name, width }))))(
    "stand beside their atoms without a line where there is room: $name at $width px", ({ name, width }) => {
      expect(lay(name, width).layout.leaders).toEqual([]);
    }
  );

  it("have straight lines where they have any, a bent one only as the exception", () => {
    for (const [name, width, most, bent] of [["quinine 13C", 640, 4, 0], ["quinine 13C", 362, 8, 1], ["4-(diphenylphosphino)benzotrifluoride 13C", 362, 5, 0], ["cholesteryl oleate 13C", 640, 12, 0], ["cholesteryl oleate 13C", 362, 28, 2]] as const) {
      const { leaders } = lay(name, width).layout;
      expect(leaders.length, `${name} ${width}`).toBeLessThanOrEqual(most);
      expect(leaders.filter(({ points }) => points.length > 2).length, `${name} ${width}`).toBeLessThanOrEqual(bent);
    }
  });

  it("leave 2-butanol lying as it is drawn, whichever nucleus is shown, while a long molecule stands upright in a narrow window", () => {
    const span = (name: string, width: number) => {
      const { atoms } = lay(name, width).layout;
      return Math.max(...atoms.map((atom) => atom.sx)) - Math.min(...atoms.map((atom) => atom.sx)) - (Math.max(...atoms.map((atom) => atom.sy)) - Math.min(...atoms.map((atom) => atom.sy)));
    };
    for (const width of WIDTHS.slice(1)) for (const name of ["2-butanol 1H", "2-butanol 13C"]) expect(span(name, width)).toBeGreaterThan(0);
    expect(span("cholesteryl oleate 13C", 362)).toBeLessThan(0);
  });

  it("are laid out as before for every caller that does not ask for them beside the atoms", () => {
    const plain = lay("quinine 13C", 362, { besideAtoms: undefined, allowUpright: undefined });
    // Each label of the shared layout has its line there.
    expect(plain.layout.leaders).toHaveLength(plain.count);
  });
});
