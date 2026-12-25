import { describe, expect, it } from "vitest";

import { annotationLetterInk } from "./annotationHeteroLabels";
import { orientAnnotationAtoms } from "./annotationOrientation";
import { estimateAnnotationTextWidth, layoutAnnotationSkeleton, layoutAtomAnnotationLabels } from "./atomAnnotationLabels";

const chain = (count: number) => Array.from({ length: count }, (_, index) => ({ index, x: index * 0.87, y: index % 2 === 0 ? 0 : 0.5, element: "C", annotation: `${index}.00` }));
const along = (count: number) => Array.from({ length: count - 1 }, (_, index) => ({ from: index, to: index + 1 }));

describe("orientAnnotationAtoms", () => {
  const turn = (count: number, width: number, besideAtoms = true) => orientAnnotationAtoms({
    atoms: chain(count), bonds: along(count), labelWidths: chain(count).map(() => 40), width, fontSize: 16, besideAtoms
  });
  const span = (atoms: readonly { x: number; y: number }[], axis: "x" | "y") => Math.max(...atoms.map((atom) => atom[axis])) - Math.min(...atoms.map((atom) => atom[axis]));

  it("stands a long molecule upright in a narrow frame, by a rotation", () => {
    const lying = chain(20), standing = turn(20, 360);
    expect(span(standing, "y")).toBeCloseTo(span(lying, "x"));
    expect(span(standing, "x")).toBeCloseTo(span(lying, "y"));
    // The turn from one bond to the next keeps its sense, so nothing is mirrored.
    const sense = (atoms: readonly { x: number; y: number }[]) => (atoms[1]!.x - atoms[0]!.x) * (atoms[2]!.y - atoms[1]!.y) - (atoms[1]!.y - atoms[0]!.y) * (atoms[2]!.x - atoms[1]!.x);
    expect(Math.sign(sense(standing))).toBe(Math.sign(sense(lying)));
  });

  it("gives a small molecule, a wide frame and a single atom back as they are", () => {
    const small = chain(4), one = chain(1);
    expect(orientAnnotationAtoms({ atoms: small, bonds: along(4), labelWidths: [40], width: 360, fontSize: 16, besideAtoms: true })).toBe(small);
    expect(orientAnnotationAtoms({ atoms: one, bonds: [], labelWidths: [40], width: 360, fontSize: 16 })).toBe(one);
    expect(span(turn(20, 2400), "x")).toBeGreaterThan(span(turn(20, 2400), "y"));
  });
});

describe("layoutAnnotationSkeleton", () => {
  it("has the atoms, scale and label sizes of the full layout", () => {
    for (const count of [4, 20]) for (const width of [262, 640]) {
      const input = { atoms: chain(count).map((atom) => (atom.index === 1 ? { ...atom, element: "O", annotation: "4.2 est. / 4.4", annotationParts: ["4.2 est.", "4.4"] } : atom)), bonds: along(count), width, fixedFontSize: 16 };
      const skeleton = layoutAnnotationSkeleton(input), full = layoutAtomAnnotationLabels(input);
      const { labels, ...rest } = skeleton;
      const { labels: placed, ...fullRest } = full;
      expect(rest).toEqual(fullRest);
      const sizes = ({ index, text, width: labelWidth, height, partLines }: (typeof labels)[number]) => ({ index, text, width: labelWidth, height, partLines });
      expect(labels.map(sizes)).toEqual([...placed].sort((a, b) => a.index - b.index).map(sizes));
    }
  });

  it("is empty for a drawing without atoms", () => {
    expect(layoutAnnotationSkeleton({ atoms: [], bonds: [], width: 300, fixedFontSize: 16 })).toMatchObject({ atoms: [], labels: [] });
  });
});

describe("annotationLetterInk", () => {
  it("is nothing for a carbon vertex, and the letter's own box around another atom", () => {
    expect(annotationLetterInk({ x: 10, y: 20, element: "C" }, undefined, 16)).toEqual([]);
    const [box] = annotationLetterInk({ x: 10, y: 20, element: "O" }, undefined, 16);
    expect(box!.width).toBeCloseTo(estimateAnnotationTextWidth("O", 16));
    expect(box!.x + box!.width / 2).toBeCloseTo(10);
    expect(box!.y + box!.height / 2).toBeCloseTo(20);
  });

  it("follows the anchor of each run of a letter with hydrogens", () => {
    const run = (text: string, textAnchor: "start" | "end" | "middle", x: number) => ({ text, script: "normal" as const, x, y: 0, textAnchor, fontSize: 16 });
    const [start, end] = annotationLetterInk({ x: 0, y: 0, element: "O" }, { runs: [run("H", "start", 6), run("H", "end", -6)] }, 16);
    expect(start!.x).toBe(6);
    expect(end!.x + end!.width).toBeCloseTo(-6);
  });
});
