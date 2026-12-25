// The declarative figures (the NMR Prediction window's structure) are planned by the code the page draws from:
// `planNativeFigureMolecule` returns each atom's label as `planMoleculeAtomLabels` lays it out and each bond's ink as
// `planPageSvgRender` draws it, so a bond ends at a letter where the page ends it. Tested below the figure's own scaling
// step, at the screen lengths the window shows.

import { ChemDraftSyntheticStylePreset, createEmptyDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import {
  nativeFigureDrawingStyle,
  planMoleculeAtomLabels,
  planNativeFigureMolecule,
  planPageSvgRender,
  type PageSvgFragment
} from "./index";

const FONT = 16;
const style = nativeFigureDrawingStyle(45, FONT);
const lengths = [9, 11, 12, 13, 14, 16, 18, 21, 25, 32, 64];
const turns = [0, 45, 90, 135, 180, 225, 270, 315];

function figure(atom: Partial<MoleculeAtom>, look: MoleculeBond["display"] | undefined, length: number, turn: number): MoleculeObject {
  const unit = { x: Math.cos(turn * Math.PI / 180), y: Math.sin(turn * Math.PI / 180) };
  const atoms: MoleculeAtom[] = [
    { id: "a0", element: "C", x: 200 - unit.x * 45, y: 200 - unit.y * 45, formalCharge: 0, labelLiteral: true },
    { id: "a1", element: "C", x: 200, y: 200, formalCharge: 0, labelLiteral: true },
    { id: "a2", element: "O", x: 200 + unit.x * length, y: 200 + unit.y * length, formalCharge: 0, labelVisible: true, labelLiteral: true, ...atom }
  ];
  const bonds: MoleculeBond[] = [
    { id: "b0", fromAtomId: "a0", toAtomId: "a1", order: "single" },
    { id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single", ...(look ? { display: look } : {}) }
  ];
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], style: { ...style }, atoms, bonds
  } as unknown as MoleculeObject;
}

interface DrawnInk { lines: number[][]; polygons: string[]; paths: string[] }

/** What the page plan draws for a bond: its lines (ends), polygons and paths, in element order. */
function pageInk(object: MoleculeObject, bondId: string): DrawnInk {
  const page = createEmptyDocument({ now: "2026-12-19T00:00:00.000Z" }).pages[0]!;
  const ink: DrawnInk = { lines: [], polygons: [], paths: [] };
  const visit = (fragment: PageSvgFragment, owner: string | undefined) => {
    if (fragment.kind === "text") return;
    const { attrs } = fragment;
    const classes = String(attrs.class ?? "").split(/\s+/);
    const own = attrs["data-bond-id"] !== undefined ? String(attrs["data-bond-id"]) : owner;
    if (own === bondId && (classes.includes("native-bond-line") || classes.includes("native-bond-hash"))) {
      if (fragment.tag === "line") ink.lines.push([attrs.x1, attrs.y1, attrs.x2, attrs.y2, attrs["stroke-width"]].map(Number));
      else if (fragment.tag === "polygon") ink.polygons.push(String(attrs.points));
      else if (fragment.tag === "path") ink.paths.push(String(attrs.d));
    }
    fragment.children.forEach((child) => visit(child, own));
  };
  planPageSvgRender({ ...page, objects: [object] }).fragments.forEach((fragment) => visit(fragment, undefined));
  return ink;
}

function plannedInk(object: MoleculeObject, bondId: string): DrawnInk {
  const ink = planNativeFigureMolecule(object, style).bonds.get(bondId)!.inks;
  return {
    lines: ink.flatMap((part) => part.lines.map((line) => [line.x1, line.y1, line.x2, line.y2, line.strokeWidth])),
    polygons: ink.flatMap((part) => part.polygons.map((polygon) => polygon.points)),
    paths: ink.flatMap((part) => part.paths.map((path) => path.d))
  };
}

describe("a figure planned as the page draws it", () => {
  const looks: [string, MoleculeBond["display"]][] = [
    ["wedge", { bondStyle: "wedge" }], ["hashed", { bondStyle: "hashed" }], ["bold", { bondStyle: "bold" }], ["wavy", { bondStyle: "wavy" }]
  ];
  const labels: [string, Partial<MoleculeAtom>][] = [
    ["OH", { element: "O", labelLiteral: false, hydrogenCount: 1 }], ["NH2", { element: "N", labelLiteral: false, hydrogenCount: 2 }],
    ["13C", { element: "C", isotope: 13 }], ["CF3", { element: "CF3" }], ["S", { element: "S" }], ["F", { element: "F" }]
  ];

  it.each(looks.flatMap(([look, display]) => labels.map(([label, atom]) => [look, display, label, atom] as const)))(
    "%s bond to %s: its ink is the page's, to the last digit", (_look, display, label, atom) => {
      for (const length of lengths) for (const turn of turns) {
        const object = figure(atom, display, length, turn);
        const page = pageInk(object, "b1");
        const planned = plannedInk(object, "b1");
        expect(planned, `${label} ${length} px ${turn} degrees`).toEqual(page);
      }
    }
  );

  it("hashed: has at least one bar at every length, and as many as the page", () => {
    for (const [label, atom] of labels) for (const length of lengths) for (const turn of turns) {
      const object = figure(atom, { bondStyle: "hashed" }, length, turn);
      const bars = planNativeFigureMolecule(object, style).bonds.get("b1")!.inks.flatMap((ink) => ink.lines).length;
      expect(bars, `${label} ${length} px ${turn} degrees`).toBeGreaterThanOrEqual(1);
      expect(bars, `${label} ${length} px ${turn} degrees`).toBe(pageInk(object, "b1").lines.length);
    }
  });

  it("returns the label as the page plans it, at the figure's style", () => {
    for (const [label, atom] of labels) for (const turn of turns) {
      const object = figure(atom, { bondStyle: "wedge" }, 30, turn);
      const page = planMoleculeAtomLabels(object, undefined, undefined, style).find((plan) => plan.atom.id === "a2")!;
      const planned = planNativeFigureMolecule(object, style).labels.get("a2")!;
      expect(planned.label, label).toBe(page.label);
      expect(planned.runs.map((run) => run.text), label).toEqual(page.layout.runs.map((run) => run.text));
      planned.runs.forEach((run, index) => {
        expect(run.x).toBeCloseTo(page.anchorOffset.x + page.layout.runs[index]!.x, 9);
        expect(run.y).toBeCloseTo(page.anchorOffset.y + page.layout.runs[index]!.y, 9);
        expect(run.textAnchor).toBe(page.layout.runs[index]!.textAnchor);
        expect(run.fontSize).toBeGreaterThan(0);
      });
    }
  });

  it("writes the hydrogens before the letter where the bond comes from the right, and draws none that are not stated", () => {
    const water = (atom: Partial<MoleculeAtom>, turn: number) =>
      planNativeFigureMolecule(figure({ element: "O", labelLiteral: false, ...atom }, { bondStyle: "hashed" }, 18, turn), style).labels.get("a2")!.label;
    expect(water({ hydrogenCount: 1 }, 0)).toBe("OH");
    expect(water({ hydrogenCount: 1 }, 180)).toBe("HO");
    expect(water({ labelLiteral: true }, 0)).toBe("O");
    expect(water({ labelLiteral: true }, 180)).toBe("O");
    expect(water({ labelLiteral: true, hydrogenCount: 0 }, 180)).toBe("O");
  });

  it("subscripts the count of two hydrogens", () => {
    const runs = planNativeFigureMolecule(figure({ element: "N", labelLiteral: false, hydrogenCount: 2 }, undefined, 40, 0), style)
      .labels.get("a2")!.runs;
    expect(runs.some((run) => run.script === "subscript" && run.text === "2")).toBe(true);
  });

  it("keeps radical dots out of the label and places them separately beside it", () => {
    const plain = figure({ element: "O" }, { bondStyle: "wedge" }, 30, 0);
    const radical = figure({ element: "O", markRadicals: 1 }, { bondStyle: "wedge" }, 30, 180);
    const plan = planNativeFigureMolecule(radical, style);
    expect(plan.labels.get("a2")!.runs.map((run) => run.text)).toEqual(["O"]);
    expect(plan.radicalDots).toHaveLength(1);
    expect(plan.radicalDots[0]).toMatchObject({ atomId: "a2", r: 2.1 });
    expect(planNativeFigureMolecule(plain, style).labels.get("a2")!.runs.map((run) => run.text)).toEqual(["O"]);
    expect(planNativeFigureMolecule(plain, style).radicalDots).toEqual([]);
  });

  it.each([
    { element: "O", labelLiteral: false, hydrogenCount: 1 },
    { element: "N", labelLiteral: false, hydrogenCount: 1 },
    { element: "N", labelLiteral: false, hydrogenCount: 2 }
  ])("keeps the wide hash end below two fifths of the letters for $element$hydrogenCount", (atom) => {
    const previous = { ...style, stylePresetId: ChemDraftSyntheticStylePreset.id, bondBoldWidthPx: 4.8 };
    for (const length of [45, 64]) for (const turn of turns) {
      const object = figure(atom, { bondStyle: "hashed" }, length, turn);
      const bars = planNativeFigureMolecule(object, style).bonds.get("b1")!.inks.flatMap((ink) => ink.lines);
      const before = planNativeFigureMolecule(object, previous).bonds.get("b1")!.inks.flatMap((ink) => ink.lines);
      const widest = Math.max(...bars.map((line) => Math.hypot(line.x2 - line.x1, line.y2 - line.y1)));
      expect(widest, `${length} px ${turn} degrees`).toBeLessThanOrEqual(FONT * 0.4);
      expect(widest, `${length} px ${turn} degrees`).toBeGreaterThan(style.bondStrokeWidthPx);
      expect(bars.length, `${length} px ${turn} degrees`).toBe(before.length);
    }
  });

  it("outlines a hashed bond by its whole tapered shape, spaces between the bars included", () => {
    const object = figure({ element: "O" }, { bondStyle: "hashed" }, 40, 0);
    const bond = planNativeFigureMolecule(object, style).bonds.get("b1")!;
    const bars = bond.inks.flatMap((ink) => ink.lines);
    // The bars' centerlines and the wedge outline's edges.
    expect(bond.outline.length).toBeGreaterThanOrEqual(bars.length + 3);
    // The outline starts at the narrow end, before the first bar, which the bars alone do not.
    const first = Math.min(...bars.map((bar) => Math.min(bar.x1, bar.x2)));
    expect(Math.min(...bond.outline.flatMap((line) => [line.x1, line.x2]))).toBeLessThan(first - 1);
  });
});
