// A group label is exported exactly as the canvas draws it (docs/plans/PLANS.md, label anchoring): turned round
// for a bond on its right ("MeO"), with the atom it bonds to on the atom. The SVG is serialized from
// the canvas's own plan (`planPageSvgRender`), and the PDF is drawn from that SVG.

import { applyPatch, createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { atomLabelGlyphBoxes, elementFragments } from "@chemdraft/layout-engine/testing";
import { planMoleculeAtomLabels, planPageSvgRender } from "@chemdraft/layout-engine";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { exportDocumentToSvg } from "./svg";

const timestamp = "2026-10-10T00:00:00.000Z";

function methoxy(carbonX: number): MoleculeObject {
  return {
    id: "mol_ome", type: "molecule", x: 80, y: 120, width: 120, height: 40, rotation: 0,
    style: { source: "chemdraft-native-drawing" },
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    atoms: [
      { id: "ome", element: "OMe", x: 140, y: 140, formalCharge: 0, labelLiteral: true },
      { id: "c1", element: "C", x: carbonX, y: 140, formalCharge: 0 },
      { id: "c2", element: "C", x: carbonX + (carbonX - 140), y: 160, formalCharge: 0 }
    ],
    bonds: [
      { id: "b1", fromAtomId: "ome", toAtomId: "c1", order: "single" },
      { id: "b2", fromAtomId: "c1", toAtomId: "c2", order: "single" }
    ]
  };
}

describe("group labels export as the canvas draws them", () => {
  it("exports isotope superscripts and D/T using the canvas label geometry", () => {
    const molecule = methoxy(180);
    molecule.atoms = [
      { id: "ome", element: "C", isotope: 13, x: 140, y: 140, formalCharge: 0 },
      { id: "c1", element: "D", x: 180, y: 140, formalCharge: 0 },
      { id: "c2", element: "T", x: 100, y: 140, formalCharge: 0 }
    ];
    molecule.bonds[1]!.fromAtomId = "ome";
    const document = applyPatch(createEmptyDocument({ now: timestamp }), {
      op: "addObject", pageId: "page_001", object: molecule
    });
    const svg = exportDocumentToSvg(document).contents;
    const parsed = new JSDOM(svg, { contentType: "image/svg+xml" }).window.document;
    const canvas = planPageSvgRender(document.pages[0]!).fragments.flatMap(elementFragments);
    for (const text of ["13CH2", "D", "T"]) {
      expect(svg).toContain(`data-atom-label="${text}"`);
      const label = canvas.find((fragment) => fragment.attrs["data-atom-label"] === text)!;
      const runs = label.children.flatMap(elementFragments)
        .filter((fragment) => fragment.attrs.class === "native-atom-label-run");
      const exportedRuns = [...parsed.querySelectorAll(`[data-atom-label="${text}"] [data-atom-label-run]`)];
      expect(exportedRuns).toHaveLength(runs.length);
      runs.forEach((run, index) => {
        expect(Number(exportedRuns[index]!.getAttribute("x"))).toBeCloseTo(Number(run.attrs.x), 3);
        expect(Number(exportedRuns[index]!.getAttribute("y"))).toBeCloseTo(Number(run.attrs.y), 3);
      });
      if (text === "13CH2") {
        expect(runs[0]!.children).toMatchObject([{ text: "13" }]);
        expect(Number(runs[0]!.attrs.y)).toBeLessThan(Number(runs[1]!.attrs.y));
      }
    }
  });

  it("exports HO/OH and H2N/NH2 with the shared layout's exact advance-box gaps", () => {
    // The left end's bond leaves to the right, so its hydrogen group leads the element.
    const chain = (id: string, element: string): MoleculeObject => ({
      id, type: "molecule", x: 90, y: 130, width: 125, height: 40, rotation: 0,
      style: { source: "chemdraft-native-drawing" },
      structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
      atoms: [
        { id: `${id}_x1`, element, x: 100, y: 140, formalCharge: 0 },
        { id: `${id}_c1`, element: "C", x: 135, y: 160, formalCharge: 0 },
        { id: `${id}_c2`, element: "C", x: 170, y: 140, formalCharge: 0 },
        { id: `${id}_x2`, element, x: 205, y: 160, formalCharge: 0 }
      ],
      bonds: [
        { id: `${id}_b1`, fromAtomId: `${id}_x1`, toAtomId: `${id}_c1`, order: "single" },
        { id: `${id}_b2`, fromAtomId: `${id}_c1`, toAtomId: `${id}_c2`, order: "single" },
        { id: `${id}_b3`, fromAtomId: `${id}_c2`, toAtomId: `${id}_x2`, order: "single" }
      ]
    });
    for (const [element, leading, trailing] of [["O", "HO", "OH"], ["N", "H2N", "NH2"]] as const) {
      const molecule = chain(`mol_${element}`, element);
      const document = applyPatch(createEmptyDocument({ now: timestamp }), { op: "addObject", pageId: "page_001", object: molecule });
      const svg = exportDocumentToSvg(document).contents;
      const parsed = new JSDOM(svg, { contentType: "image/svg+xml" }).window.document;
      const plans = planMoleculeAtomLabels(molecule);
      const gapEm = (boxes: ReturnType<typeof atomLabelGlyphBoxes>, label: string, fontSize: number) => {
        const symbol = boxes.find((box) => box.text === element)!;
        // H2 is one hydrogen group; its count's advance edge touches N in H2N.
        const hydrogens = boxes.filter((box) => box !== symbol);
        const left = Math.min(...hydrogens.map((box) => box.left));
        const right = Math.max(...hydrogens.map((box) => box.right));
        return (label.startsWith("H") ? symbol.left - right : left - symbol.right) / fontSize;
      };
      const exportedGapEm = (label: string) => {
        const plan = plans.find((candidate) => candidate.label === label)!;
        const exported = [...parsed.querySelectorAll(`[data-atom-label="${label}"] [data-atom-label-run]`)];
        expect(exported.map((run) => run.textContent)).toEqual(plan.layout.runs.map((run) => run.text));
        // The SVG carries the shared layout's run positions, as the canvas draws them.
        exported.forEach((run, index) => {
          expect(Number(run.getAttribute("x"))).toBeCloseTo(plan.layout.runs[index]!.x, 3);
          expect(run.getAttribute("text-anchor")).toBe(plan.layout.runs[index]!.textAnchor);
        });
        const boxes = atomLabelGlyphBoxes(exported.map((run, index) => ({
          ...plan.layout.runs[index]!,
          x: Number(run.getAttribute("x")),
          textAnchor: run.getAttribute("text-anchor") as "start" | "middle" | "end"
        })), plan.drawingStyle);
        const layoutBoxes = atomLabelGlyphBoxes(plan.layout.runs, plan.drawingStyle);
        const exportedGap = gapEm(boxes, label, plan.fontSizePx);
        const layoutGap = gapEm(layoutBoxes, label, plan.fontSizePx);
        expect(Math.abs(exportedGap - layoutGap), `${label}: SVG versus layout gap in em`).toBeLessThanOrEqual(1e-6);
        return exportedGap;
      };
      expect(Math.abs(exportedGapEm(leading) - exportedGapEm(trailing))).toBeLessThanOrEqual(1e-6);
    }
  });

  it.each([
    ["left", 100, "OMe", "start"],
    ["right", 180, "MeO", "end"]
  ] as const)("OMe with its bond on the %s exports as %s, anchored at its %s", (_side, carbonX, drawn, textAnchor) => {
    const document = applyPatch(
      createEmptyDocument({ title: "Anchored Label", now: timestamp }),
      { op: "addObject", pageId: "page_001", object: methoxy(carbonX) },
      { now: timestamp }
    );
    const svg = exportDocumentToSvg(document).contents;
    expect(svg).toContain(`data-atom-label="${drawn}"`);
    expect(svg).not.toContain(`data-atom-label="${drawn === "OMe" ? "MeO" : "OMe"}"`);

    // The same runs the canvas plans, at the same place.
    const label = planPageSvgRender(document.pages[0]!).fragments.flatMap(elementFragments)
      .find((fragment) => fragment.attrs["data-atom-label"] === drawn)!;
    const run = label.children.flatMap(elementFragments).find((fragment) => fragment.tag === "text")!;
    expect(run.attrs["text-anchor"]).toBe(textAnchor);
    expect(svg).toMatch(new RegExp(`<text[^>]*x="${run.attrs.x}"[^>]*text-anchor="${textAnchor}"|<text[^>]*text-anchor="${textAnchor}"[^>]*x="${run.attrs.x}"`));
  });

  // A terminal NH3+ on the left end of its bond draws H3N+ with N on the atom and its plus clear of the
  // bond (owner decision 2026-11-30). The SVG carries the canvas plan's charge run and bond ends.
  it.each([
    ["the stored literal NH3+ (charge 0)", 0, "thin", "NH3+", 0],
    ["the stored literal NH3+ (charge 0)", 30, "thin", "NH3+", 0],
    ["the literal NH3 with formal charge +1", 0, "thin", "NH3", 1],
    ["the literal NH3 with formal charge +1", 30, "thin", "NH3", 1],
    ["the stored literal NH3+ (charge 0)", 30, "bold", "NH3+", 0],
    // Round 2: the sign clears every stroke of a multiple bond; the SVG still carries the canvas plan.
    ["the stored literal NH3+ (charge 0)", 0, "double", "NH3+", 0],
    ["the literal NH3 with formal charge +1", 0, "triple", "NH3", 1]
  ] as const)("%s on a %d° rightward %s bond exports the canvas's H3N+ and bond ends", (_name, degrees, width, element, formalCharge) => {
    const bold = width === "bold";
    const order = width === "double" || width === "triple" ? width : "single";
    const radians = (degrees * Math.PI) / 180;
    const molecule: MoleculeObject = {
      id: "mol_nh3", type: "molecule", x: 120, y: 110, width: 60, height: 50, rotation: 0,
      style: { source: "chemdraft-native-drawing" },
      structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
      atoms: [
        { id: "n", element, x: 140, y: 140, formalCharge, labelLiteral: true },
        { id: "c1", element: "C", x: 140 + 22 * Math.cos(radians), y: 140 - 22 * Math.sin(radians), formalCharge: 0 }
      ],
      bonds: [{ id: "b1", fromAtomId: "n", toAtomId: "c1", order, ...(bold ? { display: { bondStyle: "bold" as const } } : {}) }]
    };
    const document = applyPatch(createEmptyDocument({ now: timestamp }), { op: "addObject", pageId: "page_001", object: molecule });
    const svg = exportDocumentToSvg(document).contents;
    const parsed = new JSDOM(svg, { contentType: "image/svg+xml" }).window.document;
    const plan = planMoleculeAtomLabels(molecule).find((candidate) => candidate.atom.id === "n")!;
    expect(plan.label).toBe("H3N+");
    expect(svg).toContain('data-atom-label="H3N+"');
    expect(svg).not.toContain('data-atom-label="NH3+"');

    // Runs: the same text, x, y and anchor as the canvas plan, the plus included.
    const canvas = planPageSvgRender(document.pages[0]!).fragments.flatMap(elementFragments);
    const canvasRuns = canvas.find((fragment) => fragment.attrs["data-atom-label"] === "H3N+")!
      .children.flatMap(elementFragments).filter((fragment) => fragment.attrs.class === "native-atom-label-run");
    const exported = [...parsed.querySelectorAll('[data-atom-label="H3N+"] [data-atom-label-run]')];
    expect(exported.map((run) => run.textContent)).toEqual(plan.layout.runs.map((run) => run.text));
    expect(exported).toHaveLength(canvasRuns.length);
    exported.forEach((run, index) => {
      expect(Number(run.getAttribute("x"))).toBeCloseTo(plan.layout.runs[index]!.x, 3);
      expect(Number(run.getAttribute("x"))).toBeCloseTo(Number(canvasRuns[index]!.attrs.x), 3);
      expect(Number(run.getAttribute("y"))).toBeCloseTo(Number(canvasRuns[index]!.attrs.y), 3);
      expect(run.getAttribute("text-anchor")).toBe(plan.layout.runs[index]!.textAnchor);
    });
    // The glyphs keep the layout's advance boxes in the SVG, to its 3-decimal coordinates.
    const exportedBoxes = atomLabelGlyphBoxes(exported.map((run, index) => ({
      ...plan.layout.runs[index]!,
      x: Number(run.getAttribute("x")),
      textAnchor: run.getAttribute("text-anchor") as "start" | "middle" | "end"
    })), plan.drawingStyle);
    const layoutBoxes = atomLabelGlyphBoxes(plan.layout.runs, plan.drawingStyle);
    exportedBoxes.forEach((box, index) => {
      expect(box.left).toBeCloseTo(layoutBoxes[index]!.left, 3);
    });
    const nitrogen = layoutBoxes.find((box) => box.text === "N")!;
    expect(plan.anchor.x + (nitrogen.left + nitrogen.right) / 2).toBeCloseTo(140, 6);

    // Bond: the visible ends the canvas draws, and none of the editor's hit targets. (The SVG writer
    // drops `class`, so the bond's pieces are matched by their bond id, in order.)
    const canvasBond = canvas.filter((fragment) => fragment.attrs["data-bond-id"] === "b1");
    const visible = canvasBond.filter((fragment) => String(fragment.attrs.class).includes("native-bond-line"));
    expect(visible.length).toBeGreaterThan(0);
    expect(canvasBond.some((fragment) => fragment.attrs.class === "native-bond-hit-target")).toBe(true);
    const exportedBond = [...parsed.querySelectorAll('[data-bond-id="b1"]')];
    expect(exportedBond.map((element) => element.tagName)).toEqual(visible.map((fragment) => fragment.tag));
    visible.forEach((fragment, index) => {
      for (const attribute of fragment.tag === "line" ? ["x1", "y1", "x2", "y2"] : ["points"]) {
        const exportedValues = String(exportedBond[index]!.getAttribute(attribute)).split(/[\s,]+/).map(Number);
        const canvasValues = String(fragment.attrs[attribute]).split(/[\s,]+/).map(Number);
        expect(exportedValues).toHaveLength(canvasValues.length);
        exportedValues.forEach((value, valueIndex) => expect(value).toBeCloseTo(canvasValues[valueIndex]!, 3));
      }
    });
    expect(canvas.filter((fragment) => fragment.attrs["data-hit-target"] !== undefined).length).toBeGreaterThan(0);
    expect(parsed.querySelectorAll("[data-hit-target]")).toHaveLength(0);
  });
});
