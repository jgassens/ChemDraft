import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  annotationBondLines,
  annotationFrame,
  annotationLabelBoxesOverlap,
  estimateAnnotationTextWidth,
  fixedTextAnnotationWidth,
  layoutAtomAnnotationLabels,
  type AnnotationAtom,
  type AnnotationLabelBox
} from "./atomAnnotationLabels";

describe("annotation bond lines", () => {
  it("keeps single strokes and scales centered double/triple gaps with the fitted drawing", () => {
    const a = { x: 10, y: 20 };
    const b = { x: 40, y: 20 };
    expect(annotationBondLines(a, b, 1)).toEqual([{ x1: 10, y1: 20, x2: 40, y2: 20 }]);
    expect(annotationBondLines(a, b, 2)).toEqual([
      { x1: 10, y1: 18.5, x2: 40, y2: 18.5 },
      { x1: 10, y1: 21.5, x2: 40, y2: 21.5 }
    ]);
    expect(annotationBondLines(a, b, 3, 0.5)).toEqual([
      { x1: 10, y1: 18.5, x2: 40, y2: 18.5 },
      { x1: 10, y1: 20, x2: 40, y2: 20 },
      { x1: 10, y1: 21.5, x2: 40, y2: 21.5 }
    ]);
  });

  it("offsets diagonal bonds perpendicularly with the existing tenth-unit rounding", () => {
    const a = { x: 1, y: 2 };
    const b = { x: 4, y: 6 };
    expect(annotationBondLines(a, b, 2, 0.5)).toEqual([
      { x1: 1.6, y1: 1.6, x2: 4.6, y2: 5.6 },
      { x1: 0.4, y1: 2.5, x2: 3.4, y2: 6.5 }
    ]);
    expect(annotationBondLines(b, a, 2, 0.5)).toEqual([
      { x1: 3.4, y1: 6.5, x2: 0.4, y2: 2.5 },
      { x1: 4.6, y1: 5.6, x2: 1.6, y2: 1.6 }
    ]);
  });

  it("preserves the fallback for unsupported orders and coincident endpoints", () => {
    expect(annotationBondLines({ x: 0, y: 0 }, { x: 0, y: 10 }, 4)).toEqual([
      { x1: 0, y1: 0, x2: 0, y2: 10 }
    ]);
    expect(annotationBondLines({ x: 1, y: 2 }, { x: 1, y: 2 }, 3, 0.2)).toEqual(
      Array.from({ length: 3 }, () => ({ x1: 1, y1: 2, x2: 1, y2: 2 }))
    );
  });
});

function inside(box: AnnotationLabelBox): void {
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(340);
  expect(box.y + box.height).toBeLessThanOrEqual(260);
}

function checkPlacement(atoms: AnnotationAtom[], bonds: { from: number; to: number }[]) {
  const input = { atoms, bonds, width: 340, height: 260 };
  const before = structuredClone(input);
  const result = layoutAtomAnnotationLabels(input);
  expect(input).toEqual(before);
  expect(layoutAtomAnnotationLabels(input)).toEqual(result);
  expect(result.labels).toHaveLength(atoms.filter((atom) => atom.annotation).length);
  for (const [index, label] of result.labels.entries()) {
    inside(label);
    expect(label.width).toBeCloseTo(estimateAnnotationTextWidth(label.text, result.labelFontSize));
    for (const other of result.labels.slice(index + 1)) {
      expect(annotationLabelBoxesOverlap(label, other)).toBe(false);
    }
    for (const atom of result.atoms) {
      const width = Math.max(26 * result.fitScale, estimateAnnotationTextWidth(atom.element, result.atomFontSize) + 4 * result.fitScale);
      const box = { x: atom.x - width / 2, y: atom.y - 13 * result.fitScale, width, height: 26 * result.fitScale };
      inside(box);
      expect(annotationLabelBoxesOverlap(label, box)).toBe(false);
    }
    for (const bond of bonds) {
      const a = result.atoms.find((atom) => atom.index === bond.from)!;
      const b = result.atoms.find((atom) => atom.index === bond.to)!;
      // Sample the rendered bond as small boxes, including its stroke and parallel offsets.
      for (let step = 0; step <= 100; step += 1) {
        const pad = 3 * result.fitScale;
        expect(annotationLabelBoxesOverlap(label, {
          x: a.x + (b.x - a.x) * step / 100 - pad,
          y: a.y + (b.y - a.y) * step / 100 - pad,
          width: pad * 2, height: pad * 2
        })).toBe(false);
      }
    }
  }
  return result;
}

describe("atom annotation labels", () => {
  it("measures the drawn numeric advances without reserving invisible trailing space", () => {
    // Helvetica/Arial digits advance 0.556 em and the decimal point advances 0.278 em.
    expect(estimateAnnotationTextWidth("7.30", 14)).toBeCloseTo((3 * 0.556 + 0.278) * 14);
    expect(estimateAnnotationTextWidth("7.30", 7)).toBeCloseTo((3 * 0.556 + 0.278) * 7);
    expect(estimateAnnotationTextWidth("128.0 / 129.0ᵢ", 14)).toBeGreaterThan(estimateAnnotationTextWidth("128.0", 14));
  });

  it("fits an annotated ring and long element labels clear of every vertex and bond", () => {
    const atoms = Array.from({ length: 8 }, (_, index) => ({
      index, x: Math.cos(index * Math.PI / 4), y: Math.sin(index * Math.PI / 4),
      element: index === 0 ? "Cl" : "C", annotation: index % 2 ? "127.34" : "126.89"
    }));
    checkPlacement(atoms, atoms.map((atom) => ({ from: atom.index, to: (atom.index + 1) % 8 })));
  });

  it("fits many explicit hydrogen annotations without clipping or dropping labels", () => {
    const atoms = Array.from({ length: 40 }, (_, index) => ({
      index, x: index % 10, y: Math.floor(index / 10),
      element: index < 10 ? "C" : "H", annotation: index % 2 ? "7.30" : "7.25 / 7.28ᵢ"
    }));
    checkPlacement(atoms, atoms.slice(1).map((atom) => ({ from: atom.index - 1, to: atom.index })));
  });

  it("handles coincident coordinates, isolated atoms and annotations wider than the viewBox", () => {
    checkPlacement(Array.from({ length: 20 }, (_, index) => ({
      index, x: 0, y: 0, element: "O", annotation: index === 0 ? "shift ".repeat(40) : "45.01"
    })), []);
    checkPlacement([{ index: 0, x: 5, y: 5, element: "H", annotation: "1.21" }], []);
    expect(layoutAtomAnnotationLabels({ atoms: [], bonds: [], width: 340, height: 260 }).labels).toEqual([]);
  });

  it("ignores non-finite vertices and bond geometry without disturbing valid placements", () => {
    const atoms = [{ index: 0, x: 5, y: 5, element: "H", annotation: "1.21" }];
    const input = { atoms, bonds: [], width: 340, height: 260 };
    expect(layoutAtomAnnotationLabels({
      ...input,
      atoms: [...atoms, { index: 1, x: Infinity, y: 0, element: "C", annotation: "bad" },
        { index: 2, x: 0, y: NaN, element: "O" }],
      bonds: [{ from: 0, to: 1 }, { from: 0, to: 2 }]
    })).toEqual(layoutAtomAnnotationLabels(input));
    expect(annotationBondLines({ x: Infinity, y: 0 }, { x: 0, y: 0 }, 1)).toEqual([]);
    expect(annotationBondLines({ x: 0, y: 0 }, { x: 0, y: 1 }, NaN)).toEqual([]);
    expect(annotationBondLines({ x: 0, y: 0 }, { x: 0, y: 1 }, 1, Infinity)).toEqual([]);
    expect(annotationBondLines({ x: Number.MAX_VALUE, y: 0 }, { x: -Number.MAX_VALUE, y: 1 }, 1)).toEqual([]);
    expect(layoutAtomAnnotationLabels({ ...input, width: Infinity }).atoms).toEqual([]);
    expect(layoutAtomAnnotationLabels({ ...input, padding: NaN })).toEqual(layoutAtomAnnotationLabels(input));
  });

  it("places all 4,000 annotations beside 8,000 bonds in a few seconds", () => {
    const atoms = Array.from({ length: 4000 }, (_, index) => ({
      index, x: index % 80, y: Math.floor(index / 80), element: "C", annotation: "128.00"
    }));
    const bonds = Array.from({ length: 8000 }, (_, index) => ({ from: index % 4000, to: (index + 1) % 4000 }));
    const start = performance.now();
    const result = layoutAtomAnnotationLabels({ atoms, bonds, width: 340, height: 260 });
    expect(performance.now() - start).toBeLessThan(2500);
    expect(result.atoms).toHaveLength(4000);
    expect(result.labels).toHaveLength(4000);
    expect(JSON.stringify(result)).not.toMatch(/null/);
  });
});

describe("atom annotation labels with a fixed text size", () => {
  const ring = Array.from({ length: 6 }, (_, index) => ({
    index, x: Math.cos(index * Math.PI / 3), y: Math.sin(index * Math.PI / 3), element: index ? "C" : "N", annotation: "127.34"
  }));
  const ringBonds = ring.map((atom) => ({ from: atom.index, to: (atom.index + 1) % 6 }));
  const zigzag = (count: number, annotation = "128.00") => ({
    atoms: Array.from({ length: count }, (_, index) => ({ index, x: index * 0.87, y: index % 2 / 2, element: "C", annotation })),
    bonds: Array.from({ length: count - 1 }, (_, index) => ({ from: index, to: index + 1 }))
  });
  const bondLength = (layout: { atoms: readonly AnnotationAtom[] }): number =>
    Math.hypot(layout.atoms[0].x - layout.atoms[1].x, layout.atoms[0].y - layout.atoms[1].y);
  const extent = (layout: { atoms: readonly AnnotationAtom[]; labels: readonly AnnotationLabelBox[] }, width: number) =>
    annotationFrame({ points: layout.atoms, boxes: layout.labels, width });

  it("keeps the fitted layout for callers that ask for no fixed size", () => {
    const input = { atoms: ring, bonds: ringBonds, width: 340, height: 260 };
    const result = layoutAtomAnnotationLabels(input);
    // Recorded before the fixed size was added.
    const rounded = JSON.stringify(result, (_, value) => typeof value === "number" ? Math.round(value * 1e6) / 1e6 : value);
    expect(createHash("sha256").update(rounded).digest("hex")).toBe("15f8329c43a42e0d7a84499c657189ea742c1478d3e567ef8b1b82b07f522e7f");
    expect(layoutAtomAnnotationLabels({ ...input, fixedFontSize: undefined })).toEqual(result);
  });

  it.each([10, 12, 16])("scales the skeleton, not the text, at %s px", (fixedFontSize) => {
    const wide = layoutAtomAnnotationLabels({ atoms: ring, bonds: ringBonds, width: 1300, fixedFontSize });
    expect([wide.labelFontSize, wide.atomFontSize]).toEqual([fixedFontSize, fixedFontSize]);
    expect(bondLength(wide)).toBeCloseTo(4 * fixedFontSize);
    const long = zigzag(24);
    const narrow = layoutAtomAnnotationLabels({ ...long, width: 300, fixedFontSize });
    expect(narrow.labelFontSize).toBe(fixedFontSize);
    expect(bondLength(narrow)).toBeLessThan(2 * fixedFontSize);
    expect(extent(narrow, 300).width).toBe(300);
    // The room missing at the sides is found above and below.
    expect(extent(narrow, 300).height).toBeGreaterThan(
      extent(layoutAtomAnnotationLabels({ ...long, width: 1300, fixedFontSize }), 1300).height
    );
  });

  it.each([160, 300, 420, 700])("keeps all labels apart and within %s px", (width) => {
    for (const { atoms, bonds } of [
      { atoms: ring, bonds: ringBonds }, zigzag(30), zigzag(80, "7.25 / 7.28ᵢ"),
      { atoms: Array.from({ length: 20 }, (_, index) => ({ index, x: 0, y: 0, element: "O", annotation: "45.01" })), bonds: [] },
      { atoms: Array.from({ length: 40 }, (_, index) => ({ index, x: index % 8, y: Math.floor(index / 8), element: index % 3 ? "C" : "H", annotation: "7.30" })), bonds: [] }
    ]) {
      const layout = layoutAtomAnnotationLabels({ atoms, bonds, width, fixedFontSize: 12 });
      expect(layout.labels).toHaveLength(atoms.length);
      for (const [index, label] of layout.labels.entries()) {
        expect(label.x).toBeGreaterThanOrEqual(8 - 1e-9);
        expect(label.x + label.width).toBeLessThanOrEqual(width - 8 + 1e-9);
        expect(label.height).toBe(15);
        for (const other of layout.labels.slice(index + 1)) expect(annotationLabelBoxesOverlap(label, other)).toBe(false);
        for (const atom of layout.atoms) {
          const half = 13 * layout.fitScale;
          expect(annotationLabelBoxesOverlap(label, { x: atom.x - half, y: atom.y - half, width: half * 2, height: half * 2 })).toBe(false);
        }
      }
      expect(layoutAtomAnnotationLabels({ atoms, bonds, width, fixedFontSize: 12 })).toEqual(layout);
    }
  });

  it("sets the parts of a long label in lines, and lets only a single long part widen the drawing", () => {
    const annotationParts = ["2.61", "2.64 (increment)", "2.85", "2.91 (increment)"];
    const atoms = [{ ...ring[0], annotation: annotationParts.join(" / "), annotationParts }, ...ring.slice(1)];
    const layoutAt = (width: number) => layoutAtomAnnotationLabels({ atoms, bonds: ringBonds, width, fixedFontSize: 12 }).labels
      .find((label) => label.index === 0)!;
    expect(layoutAt(300)).toMatchObject({ partLines: [0, 0, 1, 1], height: 30 });
    expect(layoutAt(1300)).toMatchObject({ partLines: [0, 0, 0, 0], height: 15 });
    const word = [{ ...ring[0], annotation: "shift ".repeat(40) }];
    const width = fixedTextAnnotationWidth({ atoms: word, bonds: [], width: 300, fixedFontSize: 12 });
    expect(width).toBeGreaterThan(300);
    const [label] = layoutAtomAnnotationLabels({ atoms: word, bonds: [], width, fixedFontSize: 12 }).labels;
    expect(annotationFrame({ points: [], boxes: [label], width: 300 }).width).toBeGreaterThanOrEqual(label.width);
  });

  it("asks for a new layout only when the width matters to the molecule", () => {
    const at = (molecule: Parameters<typeof fixedTextAnnotationWidth>[0]["atoms"], width: number, bonds = ringBonds) =>
      fixedTextAnnotationWidth({ atoms: molecule, bonds, width, fixedFontSize: 12 });
    expect(new Set([420, 421, 700, 1300].map((width) => at(ring, width))).size).toBe(1);
    const long = zigzag(40);
    const asked = Array.from({ length: 64 }, (_, step) => at(long.atoms, 400 + step, long.bonds));
    expect(new Set(asked).size).toBe(4);
    asked.forEach((width, step) => expect(width).toBeLessThanOrEqual(400 + step));
  });

  it("centers a drawing in its frame without scaling it", () => {
    const frame = annotationFrame({ points: [{ x: 10, y: 20 }, { x: 110, y: 40 }], boxes: [], width: 300, minHeight: 120 });
    expect(frame).toEqual({ x: -90, y: -30, width: 300, height: 120 });
    expect(annotationFrame({ points: [], boxes: [], width: 300 })).toEqual({ x: 0, y: 0, width: 300, height: 0 });
  });

  it("ignores non-finite geometry", () => {
    const clean = layoutAtomAnnotationLabels({ atoms: ring, bonds: ringBonds, width: 420, fixedFontSize: 12 });
    expect(layoutAtomAnnotationLabels({
      atoms: [...ring, { index: 9, x: Infinity, y: NaN, element: "N", annotation: "bad" }],
      bonds: [...ringBonds, { from: 0, to: 9 }], width: 420, fixedFontSize: 12
    })).toEqual(clean);
    expect(layoutAtomAnnotationLabels({ atoms: ring, bonds: ringBonds, width: NaN, fixedFontSize: 12 }).atoms).toEqual([]);
    expect(layoutAtomAnnotationLabels({ atoms: [], bonds: [], width: 420, fixedFontSize: 12 }).labels).toEqual([]);
  });

  describe("letters, and a tall drawing", () => {
    const chain = (count: number, element = "O") => ({
      atoms: Array.from({ length: count }, (_, index) => ({ index, x: index, y: 0, element, annotation: "45.01" })),
      bonds: Array.from({ length: count - 1 }, (_, index) => ({ from: index, to: index + 1 }))
    });
    const lettersApart = (layout: { atoms: readonly AnnotationAtom[] }, element: string): void => {
      const width = estimateAnnotationTextWidth(element, 12);
      for (const [index, atom] of layout.atoms.entries()) {
        for (const other of layout.atoms.slice(index + 1)) {
          const apartSideways = Math.abs(atom.x - other.x) >= width;
          const apartUpright = Math.abs(atom.y - other.y) >= 15;
          expect(apartSideways || apartUpright, `${atom.index} and ${other.index}`).toBe(true);
        }
      }
    };

    it("keeps the letters of a straight chain apart in a narrow box, which then scrolls sideways", () => {
      const { atoms, bonds } = chain(32);
      const layout = layoutAtomAnnotationLabels({ atoms, bonds, width: 234, fixedFontSize: 12 });
      lettersApart(layout, "O");
      expect(layout.atoms[1].x - layout.atoms[0].x).toBeGreaterThan(estimateAnnotationTextWidth("O", 12));
      expect(annotationFrame({ points: layout.atoms, boxes: layout.labels, width: 234 }).width).toBeGreaterThan(234);
      // The labels keep to the range the router is given.
      for (const label of layout.labels) {
        expect(label.x).toBeGreaterThanOrEqual(layout.range.left - 1e-9);
        expect(label.x + label.width).toBeLessThanOrEqual(layout.range.right + 1e-9);
      }
    });

    it("does not widen a drawing whose letters are apart already, or one that has no letters", () => {
      const letters = chain(6);
      const roomy = layoutAtomAnnotationLabels({ ...letters, width: 700, fixedFontSize: 12 });
      expect(annotationFrame({ points: roomy.atoms, boxes: roomy.labels, width: 700 }).width).toBe(700);
      const carbon = chain(32, "C");
      const layout = layoutAtomAnnotationLabels({ ...carbon, width: 234, fixedFontSize: 12 });
      expect(layout.range.right).toBe(234 - 8);
      expect(layout.atoms[1].x - layout.atoms[0].x).toBeLessThan(10);
    });

    it("spaces letters one above the other by their height, and falls back to shrinking for a huge chain", () => {
      const upright = {
        atoms: Array.from({ length: 12 }, (_, index) => ({ index, x: 0, y: index, element: "N", annotation: "50.20" })),
        bonds: Array.from({ length: 11 }, (_, index) => ({ from: index, to: index + 1 }))
      };
      lettersApart(layoutAtomAnnotationLabels({ ...upright, width: 300, fixedFontSize: 12 }), "N");
      const huge = chain(20000);
      const layout = layoutAtomAnnotationLabels({ ...huge, width: 300, fixedFontSize: 12 });
      expect(annotationFrame({ points: layout.atoms, boxes: [], width: 300 }).width).toBeLessThan(3200);
      expect(layout.atoms[1].x - layout.atoms[0].x).toBeLessThan(estimateAnnotationTextWidth("O", 12));
    });

    it("bounds the height of a drawing, so a far atom shrinks the skeleton and cannot stall the grid", () => {
      for (const far of [1e5, 1e12, 1e18, 1e30]) {
        const atoms = [
          { index: 0, x: 0, y: 0, element: "C", annotation: "10.1" },
          { index: 1, x: 0, y: 1, element: "C", annotation: "20.2" },
          { index: 2, x: 5, y: far, element: "C", annotation: "30.3" }
        ];
        const layout = layoutAtomAnnotationLabels({ atoms, bonds: [{ from: 0, to: 1 }], width: 300, fixedFontSize: 12 });
        expect(layout.labels).toHaveLength(3);
        const frame = annotationFrame({ points: layout.atoms, boxes: layout.labels, width: 300 });
        expect(frame.height).toBeLessThan(13000);
        expect(Number.isFinite(frame.height)).toBe(true);
      }
    });
  });

  it("places 4,000 annotations beside 8,000 bonds in a few seconds", () => {
    const atoms = Array.from({ length: 4000 }, (_, index) => ({
      index, x: index % 80, y: Math.floor(index / 80), element: "C", annotation: "128.00"
    }));
    const bonds = Array.from({ length: 8000 }, (_, index) => ({ from: index % 4000, to: (index + 1) % 4000 }));
    const start = performance.now();
    const result = layoutAtomAnnotationLabels({ atoms, bonds, width: 700, fixedFontSize: 12 });
    expect(performance.now() - start).toBeLessThan(2500);
    expect(result.labels).toHaveLength(4000);
    expect(extent(result, 700).width).toBe(700);
  });
});
