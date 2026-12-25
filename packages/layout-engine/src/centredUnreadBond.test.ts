// A typed label the program does not read as a group ("N(CH3)2", "CONH2") is centred on its atom, over its bond. 1.2.5
// drew 45% of that bond and covered part of it with a white outline round the letters; since bonds end at the letters'
// ink (#757) most of what was left went too. In regular upright Arial or Helvetica such a bond now shows at least what it
// showed in 1.2.5, except where that would put it on a letter shape, and no other bond changes.

import { createEmptyDocument, type MoleculeAtom, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { atomLabelReferenceGlyphBox } from "./atomLabelInk.fixture";
import { atomLabelRunClipShapes, planMoleculeAtomLabels, planPageSvgRender, textAdvanceEm, type AtomLabelClipShape, type PageSvgElementFragment } from "./index";
import { elementFragments } from "./testing";

const bondLength = 22;
/** Where the carbon lies from the label, in degrees on the page (y down): below left, below right, above left, above right. */
const directions = [150, 30, 210, 330] as const;

/** Label, letter size, then for each direction the length of bond a person saw in 1.2.5 (its drawing rasterised in Arial:
 * the line's area neither letters nor their outline cover, over its width) and the length drawn before this rule. */
const unread: [string, number, number[], number[]][] = [
  ["N(CH3)2", 12, [9.9, 9.3, 9.8, 9.8], [4.4, 4.4, 5.9, 5.9]],
  ["N(CH3)2", 15, [8.2, 8.1, 8.1, 8.0], [1.2, 1.2, 4.4, 4.4]],
  ["N(CH3)2", 20, [3.5, 3.6, 3.4, 3.3], [0.2, 0.2, 2.3, 2.3]],
  ["B(OH)2", 12, [9.6, 6.8, 9.5, 9.3], [4.4, 4.4, 5.9, 5.9]],
  ["B(OH)2", 15, [8.0, 5.0, 8.8, 8.1], [1.2, 1.2, 4.4, 4.4]],
  ["B(OH)2", 20, [3.7, 4.8, 5.2, 4.1], [0.2, 0.2, 2.3, 2.3]],
  ["Si(CH3)3", 12, [9.4, 9.9, 9.2, 9.9], [4.4, 4.4, 6.0, 5.9]],
  ["Si(CH3)3", 15, [7.4, 7.5, 7.0, 7.3], [1.5, 1.2, 4.4, 4.4]],
  ["Si(CH3)3", 20, [2.6, 2.6, 2.1, 2.3], [0.2, 0.2, 3.0, 2.3]],
  ["P(OEt)2", 12, [9.9, 8.3, 9.7, 9.7], [4.4, 4.4, 5.9, 5.9]],
  ["P(OEt)2", 15, [7.3, 5.7, 8.7, 6.9], [1.2, 1.2, 4.4, 4.4]],
  ["P(OEt)2", 20, [2.4, 2.1, 4.3, 1.7], [0.2, 0.2, 2.3, 2.3]],
  ["CONH2", 12, [9.6, 8.1, 9.4, 9.4], [6.7, 4.1, 6.3, 6.6]],
  ["CONH2", 15, [9.1, 6.0, 8.6, 6.7], [4.4, 7.5, 4.4, 4.4]],
  ["CONH2", 20, [5.8, 2.1, 4.8, 1.4], [6.8, 5.6, 6.4, 5.8]],
  ["COCH3", 12, [9.6, 9.0, 9.4, 9.4], [6.7, 9.4, 6.3, 6.6]],
  ["COCH3", 15, [9.1, 7.3, 8.6, 6.9], [4.4, 6.2, 4.4, 4.4]],
  ["COCH3", 20, [5.8, 2.5, 4.8, 1.6], [6.8, 6.4, 6.4, 6.6]],
  ["NHCH3", 12, [9.6, 9.0, 9.5, 9.5], [7.1, 9.4, 6.6, 6.6]],
  ["NHCH3", 15, [7.2, 7.1, 6.7, 6.8], [4.4, 6.2, 4.4, 4.4]],
  ["NHCH3", 20, [2.1, 2.2, 1.5, 1.5], [4.3, 4.3, 3.9, 3.9]],
  ["NHNH2", 12, [9.6, 8.1, 9.5, 9.5], [7.1, 4.1, 6.6, 6.6]],
  ["NHNH2", 15, [7.2, 6.0, 6.7, 6.7], [4.4, 7.5, 4.4, 4.4]],
  ["NHNH2", 20, [2.1, 2.1, 1.5, 1.5], [4.3, 4.3, 3.9, 3.9]],
  ["CONMe2", 12, [9.9, 9.7, 9.8, 9.7], [8.8, 7.1, 8.6, 6.7]],
  ["CONMe2", 15, [7.4, 7.2, 7.1, 8.8], [5.6, 4.4, 5.3, 4.4]],
  ["CONMe2", 20, [2.5, 2.1, 2.0, 4.4], [4.1, 4.3, 3.6, 3.5]],
  ["OCH3", 12, [9.8, 4.7, 9.7, 9.3], [8.6, 4.4, 8.4, 7.3]],
  ["OCH3", 15, [7.3, 2.7, 6.9, 8.5], [5.3, 0.6, 5.1, 4.4]],
  ["OCH3", 20, [2.3, 3.3, 1.8, 4.2], [3.9, 0.2, 3.4, 3.5]]
];

/** The six of those 120 where a line a quarter width clear of the letters is shorter than what 1.2.5 showed (a line it
 * drew partly under the letters): label, letter size and direction, then 1.2.5 and now. */
const shorter: Record<string, [number, number]> = {
  "B(OH)2 12 30": [6.8, 5.9],
  "B(OH)2 15 30": [5.0, 2.6],
  "CONMe2 15 330": [8.8, 8.2],
  "OCH3 15 30": [2.7, 1.3],
  "OCH3 15 330": [8.5, 8.2],
  "OCH3 20 30": [3.3, 0.2]
};

/** Labels drawn right before: letter size, and for each direction the length drawn then and now. */
const read: [string, number, number[]][] = [
  ["OMe", 12, [15.268430781, 15.281607695, 15.173607695, 15.173607695]],
  ["OMe", 15, [13.585538476, 13.602009619, 13.467009619, 13.467009619]],
  ["OMe", 20, [10.780717968, 10.802679492, 10.622679492, 10.622679492]],
  ["NMe2", 12, [14.732808994, 14.731080723, 14.796327612, 14.791289439]],
  ["NMe2", 15, [13.028089132, 13.027184954, 13.080082171, 13.075394672]],
  ["NMe2", 20, [10.222054509, 10.222054509, 10.246447732, 10.242748592]],
  ["CO2H", 12, [15.497176915, 14.941277248, 15.389176915, 15.101207843]],
  ["CO2H", 15, [13.871471143, 13.180199067, 13.736471143, 13.377356628]],
  ["CO2H", 20, [11.161961524, 10.258479008, 10.983705919, 10.514208464]],
  ["NHBoc", 12, [14.732808994, 14.731080723, 14.796327612, 14.791289439]],
  ["NHBoc", 15, [13.028089132, 13.027184954, 13.080082171, 13.075394672]],
  ["NHBoc", 20, [10.222054509, 10.222054509, 10.246447732, 10.242748592]],
  ["OH", 12, [11.586189911, 10.513155754, 11.467977439, 10.615986386]],
  ["OH", 15, [9.023369833, 7.641444692, 8.868558478, 7.769982983]],
  ["OH", 20, [4.762670855, 4.400000000, 4.546659013, 4.400000000]],
  ["NH2", 12, [10.808532594, 5.395471841, 10.915755532, 10.906970922]],
  ["NH2", 15, [8.010665743, 3.244339802, 8.144694414, 8.133713652]],
  ["NH2", 20, [4.400000000, 0.200000000, 4.400000000, 4.400000000]],
  ["Ph", 12, [15.168099273, 15.686097456, 15.176774712, 16.108141593]],
  ["Ph", 15, [13.602440335, 14.251959387, 13.602440335, 14.674900153]],
  ["Ph", 20, [10.995703869, 11.861729273, 10.995703869, 12.300281396]],
  ["N", 12, [14.732808994, 14.731080723, 14.796327612, 14.791289439]],
  ["N", 15, [13.028089132, 13.027184954, 13.080082171, 13.075394672]],
  ["N", 20, [10.222054509, 10.222054509, 10.246447732, 10.242748592]],
  ["O", 12, [15.268430781, 15.281607695, 15.173607695, 15.173607695]],
  ["O", 15, [13.585538476, 13.602009619, 13.467009619, 13.467009619]],
  ["O", 20, [10.780717968, 10.802679492, 10.622679492, 10.622679492]]
];

function molecule(label: string, degrees: number, size: number, style: MoleculeObject["style"] = {}, carbon: Partial<MoleculeAtom> = {}): MoleculeObject {
  const radians = degrees * Math.PI / 180;
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 200, height: 200, rotation: 0,
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    style: { source: "chemdraft-native-drawing", bondLengthPx: bondLength, atomLabelFontSizePx: size, ...style },
    atoms: [
      { id: "c", element: "C", x: 100 + bondLength * Math.cos(radians), y: 100 + bondLength * Math.sin(radians), formalCharge: 0, ...carbon },
      { id: "x", element: label, labelLiteral: true, x: 100, y: 100, formalCharge: 0 }
    ],
    bonds: [{ id: "b", fromAtomId: "c", toAtomId: "x", order: "single" }]
  };
}

function line(object: MoleculeObject): PageSvgElementFragment {
  return planPageSvgRender({ ...createEmptyDocument({ now: "2026-12-25T00:00:00.000Z" }).pages[0]!, objects: [object] })
    .fragments.flatMap(elementFragments).find((fragment) => fragment.tag === "line"
      && String(fragment.attrs.class).includes("native-bond-line") && fragment.attrs["data-bond-id"] === "b")!;
}
const drawnLength = (object: MoleculeObject) => {
  const { x1, y1, x2, y2 } = line(object).attrs;
  return Math.hypot(Number(x2) - Number(x1), Number(y2) - Number(y1));
};

/** How far outside a glyph's ink shape a point lies (negative inside it): a box with each corner rounded by its own radius. */
function outside({ box, radii }: AtomLabelClipShape, x: number, y: number): number {
  const halfWidth = box.width / 2;
  const halfHeight = box.height / 2;
  const dx = x - box.x - halfWidth;
  const dy = y - box.y - halfHeight;
  const radius = radii?.[dy < 0 ? (dx < 0 ? 0 : 1) : (dx < 0 ? 3 : 2)] ?? 0;
  const qx = Math.abs(dx) - halfWidth + radius;
  const qy = Math.abs(dy) - halfHeight + radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

/** The least distance, in line widths, from the drawn bond (both edges and its butt end) to the label's ink, the letter
 * shapes being the program's rounded ones. */
function inkGap(object: MoleculeObject): number {
  const [plan] = planMoleculeAtomLabels(object);
  const shapes = atomLabelRunClipShapes(plan!.layout.runs, plan!.drawingStyle, true)!;
  // A charge is drawn as one more sign among them.
  expect(plan!.layout.runs.some((run) => run.text.includes("+"))).toBe(object.atoms[1]!.formalCharge === 1);
  const attrs = line(object).attrs;
  expect(attrs["stroke-linecap"]).toBe("butt");
  const [x1, y1, x2, y2, width] = [attrs.x1, attrs.y1, attrs.x2, attrs.y2, attrs["stroke-width"]].map(Number) as [number, number, number, number, number];
  const length = Math.hypot(x2 - x1, y2 - y1);
  const unit = { x: (x2 - x1) / length, y: (y2 - y1) / length };
  let least = Number.POSITIVE_INFINITY;
  const probe = (along: number, across: number) => {
    const x = x1 + unit.x * along - unit.y * across - plan!.anchor.x;
    const y = y1 + unit.y * along + unit.x * across - plan!.anchor.y;
    for (const shape of shapes) least = Math.min(least, outside(shape, x, y));
  };
  for (let along = 0; along <= length; along += 0.02) {
    probe(along, -width / 2);
    probe(along, width / 2);
  }
  // The label is at the bond's far end.
  for (let across = -width / 2; across <= width / 2; across += 0.02) probe(length, across);
  return least / width;
}

describe("a bond to a label centred on its atom unread", () => {
  it.each(unread)("%s at %d px shows what it showed in 1.2.5 on a slanted bond, or is one of the six", (label, size, seen, before) => {
    directions.forEach((degrees, index) => {
      const drawn = drawnLength(molecule(label, degrees, size));
      const short = shorter[`${label} ${size} ${degrees}`];
      if (short) {
        expect(short[0], `${degrees} degrees`).toBe(seen[index]);
        expect(drawn, `${degrees} degrees`).toBeCloseTo(short[1], 1);
        expect(drawn, `${degrees} degrees`).toBeGreaterThan(before[index]! - 0.05);
      } else {
        expect(drawn, `${degrees} degrees`).toBeGreaterThanOrEqual(seen[index]! - 0.05);
        expect(drawn, `${degrees} degrees`).toBeGreaterThan(before[index]! + 0.05);
      }
      // No more than 1.2.5's line, unless the letters leave that room anyway.
      expect(drawn, `${degrees} degrees`).toBeLessThanOrEqual(0.45 * bondLength + 1e-9);
    });
  });

  it("keeps both edges of the line a quarter width off the letter shapes", () => {
    for (const [label, size] of unread) {
      for (const degrees of directions) {
        for (const formalCharge of [0, 1]) {
          const object = molecule(label, degrees, size);
          object.atoms[1]!.formalCharge = formalCharge;
          const gap = inkGap(object);
          expect(gap, `${label} ${size} px, ${degrees} degrees, charge ${formalCharge}`).toBeGreaterThanOrEqual(0.25 - 0.005);
        }
      }
    }
  });

  it.each(read)("%s at %d px keeps its bond ends", (label, size, lengths) => {
    directions.forEach((degrees, index) =>
      expect(drawnLength(molecule(label, degrees, size)), `${degrees} degrees`).toBeCloseTo(lengths[index]!, 8));
  });

  it("leaves the label's letters where they were, a bracket still taking 0.62 em", () => {
    const [plan] = planMoleculeAtomLabels(molecule("N(CH3)2", 30, 15));
    expect(plan!.layout.runs.map(({ text, x, textAnchor }) => [text, Number(x.toFixed(6)), textAnchor])).toEqual([
      ["N(CH", 0, "middle"], ["3", 19.2, "start"], [")", 25.05, "start"], ["2", 34.8, "start"]
    ]);
  });

  it("cuts only such a bond at the brackets' own ink: every other reader keeps the run's own depth", () => {
    const [plan] = planMoleculeAtomLabels(molecule("N(CH3)2", 30, 15));
    const run = plan!.layout.runs.slice(0, 1);
    // As deep as the bracket under every letter (0.97 em), against the N's own 0.718 em.
    for (const { box } of atomLabelRunClipShapes(run, plan!.drawingStyle)!) expect(box.height).toBeCloseTo(0.97 * 15, 9);
    const cut = atomLabelRunClipShapes(run, plan!.drawingStyle, true)!;
    expect(cut).toHaveLength(4);
    expect(cut[0]!.box.height).toBeCloseTo(0.718 * 15, 9);
    for (const character of "()[]") {
      const [shape] = atomLabelRunClipShapes([{ text: character, script: "normal", x: 0, y: 0, textAnchor: "start" }],
        { ...plan!.drawingStyle, atomLabelFontSizePx: 1000 }, true)!;
      const { llx, lly, urx, ury } = atomLabelReferenceGlyphBox("helvetica", character)!;
      expect(shape!.box.x, character).toBeCloseTo(llx, 6);
      expect(shape!.box.width, character).toBeCloseTo(urx - llx, 6);
      expect(shape!.box.y, character).toBeCloseTo(350 - ury, 6);
      expect(shape!.box.height, character).toBeCloseTo(ury - lly, 6);
    }
    expect(textAdvanceEm("(")).toBe(0.333);
  });

  it("does not run on where the label has a second bond", () => {
    const object = molecule("N(CH3)2", 30, 15);
    object.atoms.push({ id: "c2", element: "C", x: 78, y: 100, formalCharge: 0 });
    object.bonds.push({ id: "b2", fromAtomId: "x", toAtomId: "c2", order: "single" });
    expect(drawnLength(object)).toBeCloseTo(1.2, 1);
  });

  // The lengths drawn before this rule: the letter shapes read do not fit these, and a level bond lies along them.
  it.each<[MoleculeObject["style"], number[]]>([
    [{ atomLabelFontWeight: 700 }, [1.167949192, 1.167949192, 4.4, 4.4]],
    [{ atomLabelFontStyle: "italic" }, [1.167949192, 1.167949192, 4.4, 4.4]],
    [{ atomLabelFontFamily: "Verdana" }, [0.2, 0.2, 2.067949192, 2.067949192]],
    [{ atomLabelFontFamily: "Times New Roman" }, [0.2, 0.2, 2.067949192, 2.067949192]],
    [{ atomLabelFontFamily: "Courier New" }, [1.210210244, 0.2, 4.4, 4.4]],
    [{ atomLabelFontFamily: "Patrick Hand" }, [4.4, 0.507949192, 4.400000243, 4.4]]
  ])("leaves bold, italic and other typefaces as they were: %o", (style, lengths) => {
    directions.forEach((degrees, index) =>
      expect(drawnLength(molecule("N(CH3)2", degrees, 15, style)), `${degrees} degrees`).toBeCloseTo(lengths[index]!, 8));
  });

  // Bold at the angles where running on had shortened the bond to a stub.
  it.each([["CONH2", 20, 156, 5.963337628], ["CONH2", 20, 205, 5.770800408], ["COCH3", 20, 156, 5.963337628],
    ["COCH3", 20, 205, 5.770800408], ["CONMe2", 15, 160, 4.742842885]] as const)(
    "leaves bold as it was: %s at %d px, %d degrees", (label, size, degrees, before) => {
      expect(drawnLength(molecule(label, degrees, size, { atomLabelFontWeight: 700 }))).toBeCloseTo(before, 8);
    });

  it.each([["CONH2", 15, [0.2, 0.2]], ["N(CH3)2", 12, [0.2, 4.284]]] as const)("leaves level bonds as they were: %s at %d px", (label, size, lengths) => {
    [0, 180].forEach((degrees, index) => expect(drawnLength(molecule(label, degrees, size)), `${degrees} degrees`).toBeCloseTo(lengths[index]!, 8));
  });

  it("leaves a read label at the bond's other end its gap", () => {
    for (const degrees of directions) {
      const end = (label: string) => {
        const object = molecule(label, degrees, 15, {}, { element: "OMe", labelLiteral: true });
        const { x1, y1 } = line(object).attrs;
        return Math.hypot(Number(x1) - object.atoms[0]!.x, Number(y1) - object.atoms[0]!.y);
      };
      // No nearer the O than the bond's own least gap, half its width, leaves it.
      expect(end("CONH2"), `${degrees} degrees`).toBeGreaterThan(5);
    }
  });
});
