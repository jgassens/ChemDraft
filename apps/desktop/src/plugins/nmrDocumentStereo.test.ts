import { createEmptyDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { createSmilesMolecule, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { annotationBondLines, nativeFigureDrawingStyle } from "@chemdraft/layout-engine";
import { depictSmiles2D, perceiveStereoCentersFromMolfile } from "@chemdraft/ocl-adapter";
import type { PluginLinkedFigureStructure, PluginPanelReport } from "@chemdraft/plugin-api";
import { describe, expect, it } from "vitest";

import { layoutStructure, type AtomLabelBackground, type StructureLayout } from "./linkedFigureStructure";
import { pageInk } from "./nativePageInk.testUtils";
import { documentBondStyles } from "./nmrDocumentStereo";
import { parseReportedAtomLabel } from "./reportStructureGeometry";
import { pluginFacingStructure, pluginHandedDrawing } from "./selectionSnapshot";
import { pluginDepictions } from "./reportStructureGeometry.fixture";
import { withDocumentBondStyles, type DocumentBondStyle, type HostLinkedFigureBond, type HostLinkedFigureStructure } from "./types";

function molecule(smiles: string): MoleculeObject {
  return createSmilesMolecule(createEmptyDocument(), { x: 300, y: 250 }, depictSmiles2D(smiles), smiles);
}

function atomLabel(atom: { symbol: string; isotope?: number; charge: number; radical: number }): string {
  const charge = atom.charge === 0 ? "" : `${Math.abs(atom.charge) === 1 ? "" : Math.abs(atom.charge)}${atom.charge > 0 ? "+" : "−"}`;
  return `${atom.isotope ?? ""}${atom.symbol}${"•".repeat(atom.radical)}${charge}`;
}

interface Transform {
  name: string;
  at: (x: number, y: number) => { x: number; y: number };
}

const TRANSFORMS: Transform[] = [
  { name: "as drawn", at: (x, y) => ({ x, y }) },
  { name: "turned 90 degrees", at: (x, y) => ({ x: -y, y: x }) },
  { name: "mirrored", at: (x, y) => ({ x: -x, y }) }
];

function reportOf(molecule: MoleculeObject, transform: Transform, reverse = false): PluginPanelReport {
  const drawing = pluginHandedDrawing(molecule, pluginFacingStructure(molecule).structure)!;
  return {
    title: "NMR Prediction",
    sections: [{
      kind: "linkedFigure",
      spectrum: { nucleus: "13C", domain: { min: 0, max: 200 }, peaks: [] },
      structure: {
        atoms: drawing.atoms.map((atom, index) => ({ index, element: atomLabel(atom), ...transform.at(atom.x, atom.y) })),
        bonds: drawing.bonds.map((bond) => reverse ? { from: bond.to, to: bond.from, order: bond.order } : { from: bond.from, to: bond.to, order: bond.order })
      }
    }]
  } as PluginPanelReport;
}

interface Point { x: number; y: number }

function polygonPoints(text: string): Point[] {
  return text.trim().split(/\s+/).map((pair) => {
    const [x, y] = pair.split(",").map(Number);
    return { x: x!, y: y! };
  });
}

/** Direction and kind read from the drawing, never from the report's bond style. */
function stereoFromShapes(layout: StructureLayout, bondIndex: number, bond: HostLinkedFigureBond): DocumentBondStyle | undefined {
  const shape = layout.bonds[bondIndex]!;
  const a = layout.atoms.find((atom) => atom.index === bond.from)!;
  const b = layout.atoms.find((atom) => atom.index === bond.to)!;
  const length = Math.hypot(b.sx - a.sx, b.sy - a.sy);
  if (!(length > 0)) return undefined;
  const unit = { x: (b.sx - a.sx) / length, y: (b.sy - a.sy) / length };
  const along = (point: Point) => (point.x - a.sx) * unit.x + (point.y - a.sy) * unit.y;
  const across = (point: Point) => -(point.x - a.sx) * unit.y + (point.y - a.sy) * unit.x;
  const hashed = bond.order === 1 && shape.lines.length > 0 && shape.lines.length + (shape.polygons?.length ?? 0) >= 2;
  if (hashed) {
    const bars = shape.lines.map((line) => ({
      at: along({ x: (line.x1 + line.x2) / 2, y: (line.y1 + line.y2) / 2 }),
      width: Math.hypot(line.x2 - line.x1, line.y2 - line.y1)
    })).sort((left, right) => left.at - right.at);
    const narrowAtFrom = bars[0]!.width <= bars.at(-1)!.width;
    return { from: narrowAtFrom ? bond.from : bond.to, to: narrowAtFrom ? bond.to : bond.from, bondStyle: "hashed" };
  }
  const polygon = shape.polygons?.[0];
  if (!polygon || shape.lines.length > 0) return undefined;
  const points = polygonPoints(polygon.points);
  const projections = points.map(along);
  const first = Math.min(...projections), last = Math.max(...projections);
  const widthAt = (end: number) => {
    const near = points.filter((point) => Math.abs(along(point) - end) < 1e-6).map(across);
    return Math.max(...near) - Math.min(...near);
  };
  const narrowAtFrom = widthAt(first) <= widthAt(last);
  return { from: narrowAtFrom ? bond.from : bond.to, to: narrowAtFrom ? bond.to : bond.from, bondStyle: "wedge" };
}

function nativeFromShapes(molecule: MoleculeObject, structure: HostLinkedFigureStructure, layout: StructureLayout): MoleculeObject {
  const atoms = layout.atoms.map((atom) => {
    const identity = parseReportedAtomLabel(atom.element)!;
    return {
      id: `a${atom.index}`, element: identity.element, x: atom.sx, y: atom.sy, formalCharge: identity.charge,
      ...(identity.mass !== undefined ? { isotope: identity.mass } : {}), ...(identity.radical ? { markRadicals: identity.radical } : {})
    };
  });
  return {
    ...molecule,
    atoms,
    bonds: structure.bonds.map((bond, index) => {
      const stereo = stereoFromShapes(layout, index, bond);
      return {
        id: `b${bond.from}:${bond.to}`, fromAtomId: `a${stereo?.from ?? bond.from}`, toAtomId: `a${stereo?.to ?? bond.to}`,
        order: bond.order === 2 ? "double" as const : bond.order === 3 ? "triple" as const : "single" as const,
        ...(bond.stereo ? { stereo: bond.stereo } : {}),
        ...(stereo?.bondStyle ? { display: { bondStyle: stereo.bondStyle } } : {})
      };
    })
  } as MoleculeObject;
}

function figureOf(
  molecule: MoleculeObject,
  report: PluginPanelReport,
  alter?: (styles: DocumentBondStyle[]) => DocumentBondStyle[],
  alterLayout?: (layout: StructureLayout) => StructureLayout
) {
  const structure = report.sections[0]!.kind === "linkedFigure" ? report.sections[0]!.structure! : undefined;
  if (!structure) throw new Error("figure missing");
  const proven = documentBondStyles(molecule, report);
  if (!proven) throw new Error("stereo was not proven");
  const styles = alter?.(proven) ?? proven;
  const styled = withDocumentBondStyles(structure, styles);
  const laidOut = layoutStructure(styled, new Map(), false, 400, { fontSize: 16, besideAtoms: true, allowUpright: true });
  const layout = alterLayout?.(laidOut) ?? laidOut;
  const native = nativeFromShapes(molecule, styled, layout);
  return { native, layout, styles };
}

function descriptors(molecule: MoleculeObject): (string | undefined)[] {
  return perceiveStereoCentersFromMolfile(stereoPerceptionMolfile(molecule)).map((center) =>
    center.isStereoCenter && (center.descriptor === "R" || center.descriptor === "S") ? center.descriptor : undefined);
}

function expectReadback(native: MoleculeObject, expected: MoleculeObject): void {
  expect(native.bonds.some((bond) => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed")).toBe(true);
  expect(descriptors(native)).toEqual(descriptors(expected));
}

function reversePolygonEnds(layout: StructureLayout): StructureLayout {
  const bondIndex = layout.bonds.findIndex((bond) => (bond.polygons?.length ?? 0) > 0 && bond.lines.length === 0);
  const bond = layout.bonds[bondIndex]!;
  const points = polygonPoints(bond.polygons![0]!.points);
  const narrow = points[0]!;
  const wide = { x: (points[1]!.x + points[2]!.x) / 2, y: (points[1]!.y + points[2]!.y) / 2 };
  const center = { x: (narrow.x + wide.x) / 2, y: (narrow.y + wide.y) / 2 };
  const length = Math.hypot(wide.x - narrow.x, wide.y - narrow.y);
  const unit = { x: (wide.x - narrow.x) / length, y: (wide.y - narrow.y) / length };
  const reverse = (text: string) => polygonPoints(text).map((point) => {
    const projection = (point.x - center.x) * unit.x + (point.y - center.y) * unit.y;
    return `${point.x - 2 * projection * unit.x},${point.y - 2 * projection * unit.y}`;
  }).join(" ");
  return { ...layout, bonds: layout.bonds.map((candidate, index) => index === bondIndex
    ? { ...candidate, polygons: candidate.polygons!.map((polygon) => ({ points: reverse(polygon.points) })) }
    : candidate) };
}

const CASES = [
  ["(R)-2-butanol", "C[C@@H](O)CC"],
  ["(S)-2-butanol", "C[C@H](O)CC"],
  ["one alanine", "N[C@H](C)C(=O)O"],
  ["the other alanine", "N[C@@H](C)C(=O)O"],
  ["penicillin G", "CC1(C)S[C@@H]2[C@H](NC(=O)Cc3ccccc3)C(=O)N2[C@H]1C(=O)O"],
  ["neighboring stereo centers", "C[C@H](O)[C@@H](Cl)C"]
] as const;

describe("the stereo read back from the NMR figure", () => {
  it.each(CASES.flatMap(([name, smiles]) => TRANSFORMS.map((transform) => [name, smiles, transform] as const)))(
    "%s keeps every R/S", (_name, smiles, transform) => {
      const drawn = molecule(smiles);
      const expected = descriptors(drawn);
      expect(expected.some((descriptor) => descriptor === "R" || descriptor === "S")).toBe(true);
      const { native } = figureOf(drawn, reportOf(drawn, transform));
      expectReadback(native, drawn);
    }
  );

  it("keeps the narrow end on the stereo atom when the report lists the wide end first", () => {
    const drawn = molecule("C[C@H](O)CC");
    const report = reportOf(drawn, TRANSFORMS[0]!, true);
    const { native } = figureOf(drawn, report);
    expect(descriptors(native)).toEqual(descriptors(drawn));
    const handed = pluginHandedDrawing(drawn, pluginFacingStructure(drawn).structure)!;
    const sourceIndex = drawn.bonds.findIndex((bond) => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed");
    const source = drawn.bonds[sourceIndex]!;
    const narrow = handed.bonds[sourceIndex]!;
    expect(native.bonds.find((bond) => bond.display?.bondStyle === source.display?.bondStyle)?.fromAtomId).toBe(`a${narrow.from}`);
  });

  it("keeps R/S on a 16 px bond to OH and leaves white between its hash bars", () => {
    const drawn = molecule("C[C@H](O)CC");
    const report = reportOf(drawn, TRANSFORMS[0]!);
    const structure = report.sections[0]!.kind === "linkedFigure" ? report.sections[0]!.structure! : undefined;
    if (!structure) throw new Error("figure missing");
    const proven = documentBondStyles(drawn, report)!;
    const styled = withDocumentBondStyles(structure, proven);
    const oxygen = styled.atoms.find((atom) => atom.element === "O")!;
    const oxygenBond = styled.bonds.find((bond) => bond.from === oxygen.index || bond.to === oxygen.index)!;
    const carbonIndex = oxygenBond.from === oxygen.index ? oxygenBond.to : oxygenBond.from;
    const carbon = styled.atoms.find((atom) => atom.index === carbonIndex)!;
    const full = layoutStructure(styled, new Map(), false, 400, { fontSize: 16, besideAtoms: true, allowUpright: true });
    const fullOxygen = full.atoms.find((atom) => atom.index === oxygen.index)!;
    const fullCarbon = full.atoms.find((atom) => atom.index === carbonIndex)!;
    const ratio = 16 / Math.hypot(fullOxygen.sx - fullCarbon.sx, fullOxygen.sy - fullCarbon.sy);
    const short = { ...styled, atoms: styled.atoms.map((atom) => atom.index === oxygen.index
      ? { ...atom, x: carbon.x + (oxygen.x - carbon.x) * ratio, y: carbon.y + (oxygen.y - carbon.y) * ratio }
      : atom) };
    const layout = layoutStructure(short, new Map(), false, 400, { fontSize: 16, besideAtoms: true, allowUpright: true });
    const laidOxygen = layout.atoms.find((atom) => atom.index === oxygen.index)!;
    const laidCarbon = layout.atoms.find((atom) => atom.index === carbonIndex)!;
    expect(Math.hypot(laidOxygen.sx - laidCarbon.sx, laidOxygen.sy - laidCarbon.sy)).toBeCloseTo(16, 1);
    expect(descriptors(nativeFromShapes(drawn, short, layout))).toEqual(descriptors(drawn));
    const hashed = withDocumentBondStyles(short, proven.map((style) => style.bondStyle === "wedge" ? { ...style, bondStyle: "hashed" as const } : style));
    const hashLayout = layoutStructure(hashed, new Map(), false, 400, { fontSize: 16, besideAtoms: true, allowUpright: true });
    const bondIndex = hashed.bonds.findIndex((bond) => bond.from === oxygen.index || bond.to === oxygen.index);
    const hash = hashLayout.bonds[bondIndex]!;
    expect(hash.lines.length).toBeGreaterThanOrEqual(2);
    const from = hashLayout.atoms.find((atom) => atom.index === hashed.bonds[bondIndex]!.from)!;
    const to = hashLayout.atoms.find((atom) => atom.index === hashed.bonds[bondIndex]!.to)!;
    const length = Math.hypot(to.sx - from.sx, to.sy - from.sy);
    const unit = { x: (to.sx - from.sx) / length, y: (to.sy - from.sy) / length };
    const centers = hash.lines.map((line) => ((line.x1 + line.x2) / 2 - from.sx) * unit.x + ((line.y1 + line.y2) / 2 - from.sy) * unit.y)
      .sort((left, right) => left - right);
    for (let index = 1; index < centers.length; index++) {
      expect(centers[index]! - centers[index - 1]! - hash.strokeWidth!).toBeGreaterThanOrEqual(hash.strokeWidth! - 1e-6);
    }
  });

  it("does not change a plain bond beside a stereo bond", () => {
    const atoms = [
      { index: 0, element: "C", x: 0, y: 0 },
      { index: 1, element: "C", x: 20, y: 0 },
      { index: 2, element: "N", x: 40, y: 0 }
    ];
    const plain = { from: 0, to: 1, order: 1 } as const;
    const stereo = { from: 1, to: 2, order: 1, bondStyle: "wedge" } as const;
    const options = { fontSize: 16, besideAtoms: true };
    const before = layoutStructure({ atoms, bonds: [plain] }, new Map(), false, 400, options);
    const after = layoutStructure({ atoms, bonds: [plain, stereo] }, new Map(), false, 400, options);
    expect(after.bonds[0]!.lines).toEqual(before.bonds[0]!.lines);
  });

  // The layout scales a whole figure so its ordinary bonds are 64 px long, and a figure of only two atoms has that one
  // bond at 64 px too. A short bond is therefore made in a longer figure, and its length on screen is measured.
  it.each([{ from: "N", to: "O", length: 12 }, { from: "C", to: "O", length: 16 }])(
    "draws the bars of a $length px $from-$to hash as the page does, narrow to wide", ({ from, to, length }) => {
      const build = (reach: number): HostLinkedFigureStructure => ({
        atoms: [
          { index: 0, element: "C", x: 0, y: 0 }, { index: 1, element: "C", x: 45, y: 0 }, { index: 2, element: "C", x: 90, y: 0 },
          { index: 3, element: from, x: 135, y: 0 }, { index: 4, element: to, x: 135 + reach, y: 0 }
        ],
        bonds: [{ from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }, { from: 2, to: 3, order: 1 }, { from: 3, to: 4, order: 1, bondStyle: "hashed" }]
      });
      const options = { fontSize: 16, besideAtoms: true };
      const measure = (layout: StructureLayout) => Math.hypot(layout.atoms[4]!.sx - layout.atoms[3]!.sx, layout.atoms[4]!.sy - layout.atoms[3]!.sy);
      const trial = layoutStructure(build(45), new Map(), false, 400, options);
      const layout = layoutStructure(build(length * 45 / measure(trial)), new Map(), false, 400, options);
      expect(measure(layout)).toBeCloseTo(length, 1);
      const hash = layout.bonds[3]!;
      expect(hash.lines.length).toBeGreaterThanOrEqual(2);
      const widths = hash.lines.map((line) => Math.hypot(line.x2 - line.x1, line.y2 - line.y1));
      const centers = hash.lines.map((line) => (line.x1 + line.x2) / 2);
      const bars = widths.map((width, index) => ({ width, center: centers[index]! })).sort((left, right) => left.center - right.center);
      expect(bars[0]!.width).toBeLessThan(bars.at(-1)!.width);
      for (let index = 1; index < bars.length; index++) expect(bars[index]!.center).toBeGreaterThan(bars[index - 1]!.center);
    }
  );

  it("stays flat in a stretched layout that is neither turned nor mirrored", () => {
    const drawn = molecule("CC1(C)S[C@@H]2[C@H](NC(=O)Cc3ccccc3)C(=O)N2[C@H]1C(=O)O");
    const report = reportOf(drawn, TRANSFORMS[0]!);
    const section = report.sections[0]!;
    if (section.kind !== "linkedFigure") throw new Error("figure missing");
    section.structure!.atoms[0]!.x += 0.31;
    expect(documentBondStyles(drawn, report)).toBeUndefined();
    const layout = layoutStructure(section.structure!, new Map(), false, 400, { fontSize: 16, besideAtoms: true, allowUpright: true });
    expect(layout.bonds.every((bond) => (bond.polygons?.length ?? 0) === 0 && bond.lines.length < 3)).toBe(true);
  });

  it("fails when wedge and hash are swapped in the drawn shapes", () => {
    const drawn = molecule("C[C@H](O)CC");
    const { native } = figureOf(drawn, reportOf(drawn, TRANSFORMS[0]!), (styles) => styles.map((style) => ({
      ...style,
      ...(style.bondStyle === "wedge" || style.bondStyle === "hashed" ? {
        bondStyle: style.bondStyle === "wedge" ? "hashed" as const : "wedge" as const
      } : {})
    })));
    expect(() => expectReadback(native, drawn)).toThrow();
  });

  it("fails when the polygon's narrow and wide ends are swapped", () => {
    const drawn = molecule("C[C@H](O)CC");
    const forceWedge = (styles: DocumentBondStyle[]) => styles.map((style) => style.bondStyle === "hashed" ? { ...style, bondStyle: "wedge" as const } : style);
    const baseline = figureOf(drawn, reportOf(drawn, TRANSFORMS[0]!), forceWedge).native;
    const { native } = figureOf(drawn, reportOf(drawn, TRANSFORMS[0]!), forceWedge, reversePolygonEnds);
    expect(() => expectReadback(native, baseline)).toThrow();
  });

  it("fails when the stereo shape is missing", () => {
    const drawn = molecule("C[C@H](O)CC");
    const { native } = figureOf(drawn, reportOf(drawn, TRANSFORMS[0]!), undefined, (layout) => {
      const bondIndex = layout.bonds.findIndex((bond) => (bond.polygons?.length ?? 0) > 0 || bond.lines.length >= 3);
      return { ...layout, bonds: layout.bonds.map((bond, index) => index === bondIndex
        ? { ...bond, polygons: [], lines: [{ x1: 0, y1: 0, x2: 1, y2: 1 }] }
        : bond) };
    });
    expect(() => expectReadback(native, drawn)).toThrow();
  });

  it("keeps charged atoms and a drawn hydrogen with a wedge", () => {
    const charged = molecule("[NH3+][C@H](C)C(=O)[O-]");
    expect(descriptors(figureOf(charged, reportOf(charged, TRANSFORMS[0]!)).native)).toEqual(descriptors(charged));

    const explicit = molecule("C[C@H](O)CC");
    const center = explicit.atoms[1]!;
    explicit.atoms = [...explicit.atoms, { id: "drawnH", element: "H", x: center.x, y: center.y - 20, formalCharge: 0 }];
    explicit.bonds = [...explicit.bonds, {
      id: "drawnWedge", fromAtomId: center.id, toAtomId: "drawnH", order: "single", display: { bondStyle: "wedge" }
    }];
    expect(descriptors(figureOf(explicit, reportOf(explicit, TRANSFORMS[1]!)).native)).toEqual(descriptors(explicit));
  });

  it("stays flat when the figure cannot be mapped to the drawing", () => {
    const drawn = molecule("C[C@H](O)CC");
    const report = reportOf(drawn, TRANSFORMS[0]!);
    const section = report.sections[0]!;
    if (section.kind !== "linkedFigure") throw new Error("figure missing");
    section.structure!.atoms[0]!.element = "N";
    expect(documentBondStyles(drawn, report)).toBeUndefined();
  });
});

describe("other drawn bond styles", () => {
  it("does not read a triple bond's three lines as a hash", () => {
    const structure: HostLinkedFigureStructure = {
      atoms: [
        { index: 0, element: "C", x: 0, y: 0 },
        { index: 1, element: "C", x: 24, y: 0 },
        { index: 2, element: "N", x: 48, y: 0 }
      ],
      bonds: [{ from: 0, to: 1, order: 3 }, { from: 1, to: 2, order: 1, bondStyle: "wedge" }]
    };
    const layout = layoutStructure(structure, new Map(), false, 400, { fontSize: 16, besideAtoms: true });
    expect(layout.bonds[0]!.lines).toHaveLength(3);
    expect(stereoFromShapes(layout, 0, structure.bonds[0]!)).toBeUndefined();
    expect(stereoFromShapes(layout, 1, structure.bonds[1]!)?.bondStyle).toBe("wedge");
  });

  it("maps an abbreviation in a molecule with dative bonds", () => {
    const fixture = pluginDepictions.pph2;
    const drawn = {
      id: "abbr", type: "molecule", x: 0, y: 0, width: 100, height: 100, structureFormat: "smiles", structure: "",
      atoms: fixture.drawing.atoms, bonds: fixture.drawing.bonds
    } as unknown as MoleculeObject;
    drawn.bonds = drawn.bonds.map((bond, index) => index === 2 ? { ...bond, display: { ...bond.display, bondStyle: "wavy" as const } } : bond);
    const report = {
      title: "NMR Prediction",
      sections: [{ kind: "linkedFigure", spectrum: { nucleus: "31P", domain: { min: -20, max: 20 }, peaks: [] },
        structure: structuredClone(fixture.reported) }]
    } as PluginPanelReport;
    expect(documentBondStyles(drawn, report)).toEqual([expect.objectContaining({ bondStyle: "wavy" })]);
  });

  it("uses shared polygons and wave paths, and crosses only an either double bond", () => {
    const drawn = molecule("C/C=C/C");
    drawn.bonds = drawn.bonds.map((bond, index) => ({
      ...bond,
      ...(index === 0 ? { display: { bondStyle: "bold" as const } } : {}),
      ...(index === drawn.bonds.length - 1 ? { display: { bondStyle: "wavy" as const } } : {}),
      ...(bond.order === "double" ? { stereo: "either" as const } : {})
    }));
    const report = reportOf(drawn, TRANSFORMS[0]!);
    const { layout } = figureOf(drawn, report);
    expect(layout.bonds.some((bond) => (bond.polygons?.length ?? 0) > 0)).toBe(true);
    expect(layout.bonds.some((bond) => (bond.paths?.length ?? 0) > 0)).toBe(true);
    const crossed = layout.bonds.find((bond) => bond.stereo === "either")!;
    const [first, second] = crossed.lines;
    expect((first.x1 + first.x2) / 2).toBeCloseTo((second.x1 + second.x2) / 2);
    expect((first.y1 + first.y2) / 2).toBeCloseTo((second.y1 + second.y2) / 2);
    const a = layout.atoms[1]!, b = layout.atoms[2]!;
    const bondLength = Math.hypot(b.sx - a.sx, b.sy - a.sy);
    expect(Math.hypot(first.x1 - second.x1, first.y1 - second.y1)).toBeCloseTo(bondLength * 0.18, 6);
    expect(Math.hypot(first.x2 - second.x2, first.y2 - second.y2)).toBeCloseTo(bondLength * 0.18, 6);
    const boldPoints = polygonPoints(layout.bonds[0]!.polygons![0]!.points);
    const boldLength = Math.hypot(b.sx - layout.atoms[0]!.sx, b.sy - layout.atoms[0]!.sy);
    const normal = { x: -(b.sy - layout.atoms[0]!.sy) / boldLength, y: (b.sx - layout.atoms[0]!.sx) / boldLength };
    const boldOffsets = boldPoints.map((point) => point.x * normal.x + point.y * normal.y);
    expect(Math.max(...boldOffsets) - Math.min(...boldOffsets)).toBeGreaterThan(1.6);
    expect(layout.bonds.at(-1)!.strokeWidth).toBe(1.6);
  });
});

type FigureLabel = { name: string; element: string; hydrogens?: number };
type ConnectivityOrder = 1 | 2 | 3 | "dative";
type BondSegment = { x1: number; y1: number; x2: number; y2: number };

const figureScale = new Map<number, number>();

function connectivityLayout(label: FigureLabel, labelAt: 3 | 4, order: ConnectivityOrder, target: number, degrees: number) {
  const unit = { x: Math.cos(degrees * Math.PI / 180), y: Math.sin(degrees * Math.PI / 180) };
  const build = (length: number): HostLinkedFigureStructure => ({
    atoms: [
      ...[3, 2, 1, 0].map((back, index) => ({
        index, element: index === labelAt ? label.element : "C",
        x: 200 - unit.x * 45 * back, y: 200 - unit.y * 45 * back
      })),
      { index: 4, element: labelAt === 4 ? label.element : "C", x: 200 + unit.x * length, y: 200 + unit.y * length }
    ],
    bonds: [
      { from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }, { from: 2, to: 3, order: 1 },
      { from: 3, to: 4, order: order === "dative" ? 1 : order, ...(order === "dative" ? { dative: true } : {}) }
    ]
  });
  const options = {
    fontSize: 16, besideAtoms: true,
    ...(label.hydrogens !== undefined ? { hydrogens: new Map([[labelAt, label.hydrogens]]) } : {})
  };
  if (!figureScale.has(degrees)) {
    const trial = layoutStructure(build(45), new Map(), false, 400, options);
    figureScale.set(degrees, Math.hypot(trial.atoms[4]!.sx - trial.atoms[3]!.sx, trial.atoms[4]!.sy - trial.atoms[3]!.sy) / 45);
  }
  return layoutStructure(build(target / figureScale.get(degrees)!), new Map(), false, 400, options);
}

function coveredInterval(line: BondSegment, background: AtomLabelBackground): [number, number] | undefined {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  if (!(length > 0)) return undefined;
  const ux = (line.x2 - line.x1) / length, uy = (line.y2 - line.y1) / length;
  if (background.kind === "circle") {
    const dx = background.cx - line.x1, dy = background.cy - line.y1;
    const along = dx * ux + dy * uy, across = dx * uy - dy * ux;
    if (Math.abs(across) >= background.r) return undefined;
    const half = Math.sqrt(background.r * background.r - across * across);
    return [along - half, along + half];
  }
  let near = -Infinity, far = Infinity;
  for (const [at, min, max, step] of [
    [line.x1, background.x, background.x + background.width, ux],
    [line.y1, background.y, background.y + background.height, uy]
  ] as const) {
    if (Math.abs(step) < 1e-12) {
      if (at < min || at > max) return undefined;
      continue;
    }
    const first = (min - at) / step, second = (max - at) / step;
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
  }
  return far >= near ? [near, far] : undefined;
}

function visibleBondPieces(line: BondSegment, backgrounds: readonly AtomLabelBackground[]): [number, number][] {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  let pieces: [number, number][] = [[0, length]];
  for (const background of backgrounds) {
    const covered = coveredInterval(line, background);
    if (!covered) continue;
    pieces = pieces.flatMap(([from, to]): [number, number][] => [
      [from, Math.min(to, covered[0])], [Math.max(from, covered[1]), to]
    ]);
  }
  return pieces.filter(([from, to]) => to - from > 1e-6);
}

/** The molecule of a laid-out connectivity figure as the page draws it: the same atoms at the same positions and style. */
function pageMoleculeOf(layout: StructureLayout, label: FigureLabel, labelAt: 3 | 4, order: ConnectivityOrder): MoleculeObject {
  const identity = parseReportedAtomLabel(label.element);
  const atoms: MoleculeAtom[] = layout.atoms.map((atom) => {
    const base = { id: `a${atom.index}`, x: atom.sx, y: atom.sy, formalCharge: 0 };
    if (atom.index !== labelAt) return { ...base, element: "C" };
    return {
      ...base, element: identity?.element ?? label.element, formalCharge: identity?.charge ?? 0, labelVisible: true,
      ...(identity?.mass !== undefined ? { isotope: identity.mass } : {}),
      ...(identity?.radical ? { markRadicals: identity.radical } : {}),
      ...(label.hydrogens !== undefined ? { hydrogenCount: label.hydrogens } : { labelLiteral: true })
    };
  });
  const bonds: MoleculeBond[] = [[0, 1], [1, 2], [2, 3], [3, 4]].map(([from, to], index) => ({
    id: `b${index}`, fromAtomId: `a${from}`, toAtomId: `a${to}`,
    order: index === 3 && order === 2 ? "double" : index === 3 && order === 3 ? "triple" : "single",
    ...(index === 3 && order === "dative" ? { display: { bondStyle: "dashed" as const } } : {})
  }));
  return {
    id: "m", type: "molecule", x: 0, y: 0, width: 400, height: 400, rotation: 0, structureFormat: "smiles", structure: "",
    superatoms: [], rGroups: [], atoms, bonds, style: { ...nativeFigureDrawingStyle(45 * layout.fitScale, 16) }
  } as unknown as MoleculeObject;
}

describe("plain connectivity beside wide atom labels", () => {
  const labels: FigureLabel[] = [
    { name: "13C", element: "13C" }, { name: "O-", element: "O−" }, { name: "Pd", element: "Pd" },
    { name: "NH2", element: "N", hydrogens: 2 }, { name: "NH3+", element: "N+", hydrogens: 3 },
    { name: "CF3", element: "CF3" }, { name: "OH", element: "O", hydrogens: 1 }, { name: "O radical", element: "O•" }
  ];

  // Why this compares with the page and does not ask for a visible minimum: beside labels that nearly touch, the
  // page itself draws only a hair of a short bond (`labelEndpointClearance` keeps "what is left, down to a hair"
  // when the letters leave no room), and the window is meant to show exactly what the page shows. So a bond taken
  // from the page plan (`clearOfLetters`) is held to the page's own lines, and a bond kept atom to atom, which
  // the window clips itself, is held to a visible piece.
  it("matches the page's lines for plan bonds and shows one 2 px piece for atom-to-atom bonds", () => {
    const failures: string[] = [];
    let cases = 0, fromPlan = 0, atomToAtom = 0;
    for (const label of labels) for (const labelAt of [3, 4] as const)
      for (const order of [1, 2, 3, "dative"] as const)
        for (const length of [18, 21, 24, 30, 45, 64]) for (const degrees of [30, 150, 195, 210, 225]) {
          cases += 1;
          const where = `${label.name} on atom ${labelAt}, ${order}, ${length} px, ${degrees} degrees`;
          const layout = connectivityLayout(label, labelAt, order, length, degrees);
          const measured = Math.hypot(layout.atoms[4]!.sx - layout.atoms[3]!.sx, layout.atoms[4]!.sy - layout.atoms[3]!.sy);
          const bond = layout.bonds[3]!;
          const expected = order === "dative" ? 1 : order;
          if (bond.lines.length !== expected) failures.push(`${where}: ${bond.lines.length} lines, expected ${expected}`);
          if (bond.lines.length === 0) continue;
          if (order === "dative" && !bond.dash) failures.push(`${where}: no dash pattern`);
          if (bond.clearOfLetters) {
            fromPlan += 1;
            // The page draws a dative bond as one dashed line, so its whole line is compared by its first and last end.
            const page = pageInk(pageMoleculeOf(layout, label, labelAt, order), "b3");
            if (page.lines.length !== bond.lines.length) {
              failures.push(`${where}: ${bond.lines.length} lines, the page draws ${page.lines.length}`);
              continue;
            }
            bond.lines.forEach((line, index) => {
              const theirs = page.lines[index]!;
              const apart = (first: Point, second: Point) => Math.hypot(first.x - second.x, first.y - second.y);
              const start = { x: line.x1, y: line.y1 }, end = { x: line.x2, y: line.y2 };
              const forward = Math.max(apart(start, { x: theirs.x1, y: theirs.y1 }), apart(end, { x: theirs.x2, y: theirs.y2 }));
              const reverse = Math.max(apart(start, { x: theirs.x2, y: theirs.y2 }), apart(end, { x: theirs.x1, y: theirs.y1 }));
              if (Math.min(forward, reverse) > 0.1) {
                failures.push(`${where}: line ${index} is (${line.x1.toFixed(3)}, ${line.y1.toFixed(3)})-(${line.x2.toFixed(3)}, ${line.y2.toFixed(3)}), the page draws (${theirs.x1.toFixed(3)}, ${theirs.y1.toFixed(3)})-(${theirs.x2.toFixed(3)}, ${theirs.y2.toFixed(3)}), ${Math.min(forward, reverse).toFixed(3)} px apart; bond=${measured.toFixed(3)} px`);
              }
            });
            continue;
          }
          atomToAtom += 1;
          const backgrounds = layout.atoms.filter((atom) => atom.index === 3 || atom.index === 4)
            .flatMap((atom) => atom.backgrounds ?? []);
          bond.lines.forEach((line, index) => {
            const pieces = visibleBondPieces(line, backgrounds);
            if (pieces.length !== 1 || pieces[0]![1] - pieces[0]![0] < 2) {
              failures.push(`${where}: line ${index} has ${pieces.length} pieces, ${pieces.map(([from, to]) => (to - from).toFixed(3)).join(", ")} px visible; bond=${measured.toFixed(3)} px`);
            }
          });
        }
    expect(fromPlan, "bonds taken from the plan").toBeGreaterThan(0);
    expect(atomToAtom, "bonds kept atom to atom").toBeGreaterThan(0);
    expect(failures.slice(0, 12), `${failures.length} failures in ${cases} cases (${fromPlan} from the plan, ${atomToAtom} atom to atom)`).toEqual([]);
  });
});

describe("ordinary figures keep their atom-to-atom bonds", () => {
  function source(name: "ethanol" | "benzene" | "acetic acid"): HostLinkedFigureStructure {
    if (name === "ethanol") return {
      atoms: [{ index: 0, element: "C", x: 0, y: 0 }, { index: 1, element: "C", x: 45, y: 0 }, { index: 2, element: "O", x: 90, y: 0 }],
      bonds: [{ from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }]
    };
    if (name === "benzene") return {
      atoms: Array.from({ length: 6 }, (_, index) => ({
        index, element: "C", x: 45 * Math.cos(index * Math.PI / 3), y: 45 * Math.sin(index * Math.PI / 3)
      })),
      bonds: Array.from({ length: 6 }, (_, index) => ({
        from: index, to: (index + 1) % 6, order: index % 2 === 0 ? 2 as const : 1 as const
      }))
    };
    return {
      atoms: [
        { index: 0, element: "C", x: 0, y: 0 }, { index: 1, element: "C", x: 45, y: 0 },
        { index: 2, element: "O", x: 90, y: 0 }, { index: 3, element: "O", x: 45, y: -45 }
      ],
      bonds: [{ from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 2 }, { from: 1, to: 3, order: 1 }]
    };
  }

  it.each(["ethanol", "benzene", "acetic acid"] as const)("%s is drawn as before at 45 px and more", (name) => {
    for (const target of [45, 64, 90]) {
      const hydrogens = name === "ethanol" ? new Map([[2, 1]]) : name === "acetic acid" ? new Map([[3, 1]]) : new Map<number, number>();
      const options = { fontSize: 16, besideAtoms: true, ...(hydrogens.size > 0 ? { hydrogens } : {}) };
      const scaled = (factor: number) => {
        const original = source(name);
        return { ...original, atoms: original.atoms.map(atom => ({ ...atom, x: atom.x * factor, y: atom.y * factor })) };
      };
      const trial = layoutStructure(scaled(1), new Map(), false, 400, options);
      const trialLength = Math.hypot(trial.atoms[1]!.sx - trial.atoms[0]!.sx, trial.atoms[1]!.sy - trial.atoms[0]!.sy);
      const structure = scaled(target / trialLength);
      const layout = layoutStructure(structure, new Map(), false, 400, options);
      structure.bonds.forEach((bond, index) => {
        const from = layout.atoms[bond.from]!, to = layout.atoms[bond.to]!;
        const expected = annotationBondLines({ x: from.sx, y: from.sy }, { x: to.sx, y: to.sy }, bond.order, layout.fitScale);
        expect(layout.bonds[index]!.clearOfLetters, `${name} ${target} px bond ${index}`).toBeUndefined();
        expect(layout.bonds[index]!.lines, `${name} ${target} px bond ${index}`).toEqual(expected);
      });
    }
  });
});
