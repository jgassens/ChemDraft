// @vitest-environment jsdom

import { annotationLetterInk } from "@chemdraft/layout-engine";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { layoutStructure, StructureDrawing, structureFrame, type AtomLabelBackground, type StructureLayout } from "./linkedFigureStructure";
import type { HostLinkedFigureBond, HostLinkedFigureStructure } from "./types";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | undefined;
let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const FONT = 16;

interface Case {
  element: string;
  /** Hydrogens the report is certain of; undefined where it states none. */
  hydrogens: number | undefined;
}

const LETTERS: Case[] = [
  { element: "N", hydrogens: 1 }, { element: "N", hydrogens: undefined },
  { element: "O", hydrogens: 1 }, { element: "O", hydrogens: undefined },
  { element: "S", hydrogens: 1 }, { element: "S", hydrogens: undefined },
  { element: "F", hydrogens: undefined }
];

type Look = "hashed" | "wedge" | "wavy" | "bold" | "crossed";
const LOOKS: Look[] = ["hashed", "wedge", "wavy", "bold", "crossed"];
const ANGLES = [0, 90, 270, 35, 215];

function structureOf(element: string, look: Look, length: number, angle: number): HostLinkedFigureStructure {
  const radians = angle * Math.PI / 180;
  const bond: HostLinkedFigureBond = look === "crossed"
    ? { from: 0, to: 1, order: 2, stereo: "either" }
    : { from: 0, to: 1, order: 1, bondStyle: look };
  return {
    atoms: [{ index: 0, element: "C", x: 0, y: 0 }, { index: 1, element, x: Math.cos(radians) * length, y: Math.sin(radians) * length }],
    bonds: [bond]
  };
}

function layOut(structure: HostLinkedFigureStructure, hydrogens: number | undefined, shifts = new Map()): StructureLayout {
  return layoutStructure(structure, shifts, false, 400, {
    fontSize: FONT, besideAtoms: true,
    ...(hydrogens !== undefined ? { hydrogens: new Map([[1, hydrogens]]) } : {})
  });
}

async function draw(layout: StructureLayout, onHoverAtom: (index: number | null) => void = () => undefined, active: number[] = [],
  shifts = new Map<number, { label: string; variant: "primary" | "alternative" }[]>()): Promise<SVGSVGElement> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(StructureDrawing, {
    layout, frame: structureFrame(layout, 400), atomShift: shifts, atomQuality: new Map(), activeAtoms: new Set(active), onHoverAtom
  })));
  return container.querySelector<SVGSVGElement>("svg.lf-structure")!;
}

/** Document order of every element of the drawing. */
function orderOf(svg: SVGSVGElement): Map<Element, number> {
  return new Map([...svg.querySelectorAll("*")].map((element, index) => [element, index]));
}

describe("painting order of the NMR structure", () => {
  const cases = LETTERS.flatMap((letter) => LOOKS.flatMap((look) => ANGLES.map((angle) => [letter, look, angle] as const)));
  it.each(cases)("paints no background after a %j %s bond at %d degrees, and the letters after it", async (letter, look, angle) => {
    const structure = structureOf(letter.element, look, 45, angle);
    const layout = layOut(structure, letter.hydrogens);
    expect(layout.bonds[0]!.clearOfLetters).toBe(true);
    const shifts = new Map([[1, [{ label: "12.3", variant: "primary" as const }]], [0, [{ label: "45.6", variant: "primary" as const }]]]);
    const svg = await draw(layout, undefined, [1], shifts);
    const order = orderOf(svg);
    const bond = order.get(svg.querySelector("g.lf-bond")!)!;
    const lastOf = (selector: string) => Math.max(...[...svg.querySelectorAll(selector)].map((node) => order.get(node)!));
    const firstOf = (selector: string) => Math.min(...[...svg.querySelectorAll(selector)].map((node) => order.get(node)!));
    expect(svg.querySelectorAll(".lf-atom-bg").length).toBeGreaterThan(0);
    expect(lastOf(".lf-atom-bg")).toBeLessThan(bond);
    expect(lastOf(".lf-atom-halo")).toBeLessThan(bond);
    expect(firstOf(".lf-atom-label")).toBeGreaterThan(bond);
    expect(firstOf(".lf-shift-label")).toBeGreaterThan(bond);
    expect(firstOf(".lf-label-background")).toBeGreaterThan(bond);
    expect(firstOf(".lf-hit")).toBeGreaterThan(bond);
  });

  it("keeps the highlight under the background, and the plain bonds and leaders under both", async () => {
    const structure: HostLinkedFigureStructure = {
      atoms: [{ index: 0, element: "C", x: 0, y: 0 }, { index: 1, element: "O", x: 45, y: 0 }, { index: 2, element: "C", x: 90, y: 0 }],
      bonds: [{ from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1, bondStyle: "wedge" }]
    };
    const layout = layOut(structure, 1);
    const svg = await draw(layout, undefined, [1]);
    const order = orderOf(svg);
    const halo = order.get(svg.querySelector(".lf-atom-halo")!)!;
    const background = order.get(svg.querySelector(".lf-atom-bg")!)!;
    const [plain, clear] = [...svg.querySelectorAll("g.lf-bond")].map((node) => order.get(node)!) as [number, number];
    expect(plain).toBeLessThan(halo);
    expect(halo).toBeLessThan(background);
    expect(background).toBeLessThan(clear);
  });

  it("answers to the pointer at the wide end of a bond, which takes no pointer events itself", async () => {
    for (const look of LOOKS) {
      const structure = structureOf("N", look, 45, 35);
      const layout = layOut(structure, 1);
      const hovered: (number | null)[] = [];
      const svg = await draw(layout, (index) => hovered.push(index));
      const bond = svg.querySelector("g.lf-bond")!;
      expect(bond.closest("[pointer-events='none']"), look).not.toBeNull();
      const order = orderOf(svg);
      const hit = svg.querySelector<SVGCircleElement>('g.lf-atom[data-atom-index="1"] > .lf-hit')!;
      expect(order.get(hit)!, look).toBeGreaterThan(order.get(bond)!);
      // Every point of the bond near the atom lies inside the hover target.
      const atom = layout.atoms[1]!;
      const radius = Number(hit.getAttribute("r"));
      const points = [...bond.querySelectorAll("line")].flatMap((line) => [
        [Number(line.getAttribute("x1")), Number(line.getAttribute("y1"))], [Number(line.getAttribute("x2")), Number(line.getAttribute("y2"))]
      ]);
      const wide = Math.max(...points.map(([x, y]) => Math.hypot(x! - atom.sx, y! - atom.sy)).filter((distance) => distance < 45));
      expect(wide, look).toBeLessThan(radius + 40);
      await act(async () => { hit.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
      expect(hovered.at(-1), look).toBe(1);
      await act(async () => { hit.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })); });
      expect(hovered.at(-1), look).toBeNull();
      await act(async () => root?.unmount());
      container?.remove();
    }
  });

  it("answers to the pointer over a label background too", async () => {
    const structure = structureOf("N", "wedge", 45, 0);
    const layout = layOut(structure, 2);
    const hovered: (number | null)[] = [];
    const svg = await draw(layout, (index) => hovered.push(index));
    const background = svg.querySelector(".lf-atom-bg")!;
    await act(async () => { background.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(hovered.at(-1)).toBe(1);
  });
});

/**
 * A figure with one short bond: a straight chain of three ordinary bonds, then the lettered atom beyond it. The layout
 * scales a whole figure so its ordinary bonds are 64 px long (a two-atom figure's one bond is scaled to 64 px too), so
 * the input length that gives `target` px on screen comes from one trial layout, and the result is measured.
 */
function shortBond(letter: Case, look: Exclude<Look, "crossed">, target: number, angle: number) {
  const unit = { x: Math.cos(angle * Math.PI / 180), y: Math.sin(angle * Math.PI / 180) };
  const build = (length: number): HostLinkedFigureStructure => ({
    atoms: [
      ...[3, 2, 1, 0].map((back, index) => ({ index, element: "C", x: 200 - unit.x * 45 * back, y: 200 - unit.y * 45 * back })),
      { index: 4, element: letter.element, x: 200 + unit.x * length, y: 200 + unit.y * length }
    ],
    bonds: [{ from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }, { from: 2, to: 3, order: 1 }, { from: 3, to: 4, order: 1, bondStyle: look }]
  });
  const options = { fontSize: FONT, besideAtoms: true, ...(letter.hydrogens !== undefined ? { hydrogens: new Map([[4, letter.hydrogens]]) } : {}) };
  const measure = (layout: StructureLayout) => Math.hypot(layout.atoms[4]!.sx - layout.atoms[3]!.sx, layout.atoms[4]!.sy - layout.atoms[3]!.sy);
  const trial = layoutStructure(build(45), new Map(), false, 400, options);
  const layout = layoutStructure(build(target * 45 / measure(trial)), new Map(), false, 400, options);
  return { layout, measured: measure(layout) };
}

describe("a short hashed bond to a letter", () => {
  const lengths = [9, 11, 12, 13, 14, 16, 18, 21, 25, 32, 64];
  const cases = LETTERS.flatMap((letter) => lengths.flatMap((length) => [0, 90, 180, 270, 45, 225].map((angle) => [letter, length, angle] as const)));

  it.each(cases)("draws at least one bar for %j at %d px, %d degrees, and the bond is that short on screen", (letter, length, angle) => {
    const { layout, measured } = shortBond(letter, "hashed", length, angle);
    expect(measured).toBeCloseTo(length, 1);
    const bond = layout.bonds[3]!;
    expect(bond.lines.length).toBeGreaterThanOrEqual(1);
    // Two bars with white between them read as a hash; at 16 px and more the page draws that, so the window does.
    if (length >= 16) expect(bond.lines.length).toBeGreaterThanOrEqual(2);
    // White between the bars where the page leaves it: its own bars fuse on a bond shorter than about 21 px that a wide
    // label crowds (a 13C bond from the left, an OH 14 px long), and the window draws the page's bars, not its own.
    if (length < 25) return;
    const unit = { x: Math.cos(angle * Math.PI / 180), y: Math.sin(angle * Math.PI / 180) };
    const centers = bond.lines.map((line) => (line.x1 + line.x2) / 2 * unit.x + (line.y1 + line.y2) / 2 * unit.y).sort((left, right) => left - right);
    for (let index = 1; index < centers.length; index++) expect(centers[index]! - centers[index - 1]! - bond.strokeWidth!).toBeGreaterThan(0);
  });

  it("keeps the stroke and the wide end of the bars as the window always drew them", () => {
    const { layout } = shortBond({ element: "O", hydrogens: 1 }, "hashed", 25, 0);
    expect(layout.bonds[3]!.strokeWidth).toBe(1.6);
    const widths = layout.bonds[3]!.lines.map((line) => Math.hypot(line.x2 - line.x1, line.y2 - line.y1));
    expect(widths[0]).toBeLessThan(widths.at(-1)!);
  });
});


type Connectivity = "single" | "double" | "dative";
type Segment = { x1: number; y1: number; x2: number; y2: number };

function connectivityBond(label: Case, kind: Connectivity, target: number, angle: number, from?: Case) {
  const unit = { x: Math.cos(angle * Math.PI / 180), y: Math.sin(angle * Math.PI / 180) };
  const build = (length: number): HostLinkedFigureStructure => ({
    atoms: [
      ...[3, 2, 1, 0].map((back, index) => ({ index, element: index === 3 && from ? from.element : "C",
        x: 200 - unit.x * 45 * back, y: 200 - unit.y * 45 * back })),
      { index: 4, element: label.element, x: 200 + unit.x * length, y: 200 + unit.y * length }
    ],
    bonds: [
      { from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }, { from: 2, to: 3, order: 1 },
      { from: 3, to: 4, order: kind === "double" ? 2 : 1, ...(kind === "dative" ? { dative: true } : {}) }
    ]
  });
  const hydrogens = new Map<number, number>();
  if (from?.hydrogens !== undefined) hydrogens.set(3, from.hydrogens);
  if (label.hydrogens !== undefined) hydrogens.set(4, label.hydrogens);
  const options = { fontSize: FONT, besideAtoms: true, ...(hydrogens.size > 0 ? { hydrogens } : {}) };
  const measure = (layout: StructureLayout) => Math.hypot(layout.atoms[4]!.sx - layout.atoms[3]!.sx, layout.atoms[4]!.sy - layout.atoms[3]!.sy);
  const trial = layoutStructure(build(45), new Map(), false, 400, options);
  const layout = layoutStructure(build(target * 45 / measure(trial)), new Map(), false, 400, options);
  return { layout, measured: measure(layout) };
}

function backgroundIntervals(line: Segment, background: AtomLabelBackground): [number, number][] {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  if (!(length > 0)) return [];
  const ux = (line.x2 - line.x1) / length, uy = (line.y2 - line.y1) / length;
  if (background.kind === "circle") {
    const dx = background.cx - line.x1, dy = background.cy - line.y1;
    const along = dx * ux + dy * uy, across = dx * uy - dy * ux;
    if (Math.abs(across) >= background.r) return [];
    const half = Math.sqrt(background.r * background.r - across * across);
    return [[along - half, along + half]];
  }
  let near = -Infinity, far = Infinity;
  for (const [at, min, max, step] of [
    [line.x1, background.x, background.x + background.width, ux],
    [line.y1, background.y, background.y + background.height, uy]
  ] as const) {
    if (Math.abs(step) < 1e-12) {
      if (at < min || at > max) return [];
      continue;
    }
    const first = (min - at) / step, second = (max - at) / step;
    near = Math.max(near, Math.min(first, second));
    far = Math.min(far, Math.max(first, second));
  }
  return far >= near ? [[near, far]] : [];
}

function visiblePieces(line: Segment, backgrounds: readonly AtomLabelBackground[]): [number, number][] {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  let pieces: [number, number][] = [[0, length]];
  for (const background of backgrounds) for (const [a, b] of backgroundIntervals(line, background)) {
    pieces = pieces.flatMap(([p, q]): [number, number][] => [[p, Math.min(q, a)], [Math.max(p, b), q]]);
  }
  return pieces.filter(([p, q]) => q - p > 1e-6);
}

const pieceLength = (pieces: readonly [number, number][]) => pieces.reduce((sum, [p, q]) => sum + q - p, 0);

describe("label backgrounds leave ordinary connectivity visible", () => {
  const labels: Case[] = [
    { element: "C", hydrogens: undefined }, { element: "O", hydrogens: undefined }, { element: "13C", hydrogens: undefined },
    { element: "O\u2212", hydrogens: undefined }, { element: "Pd", hydrogens: undefined },
    { element: "N+", hydrogens: 3 }, { element: "CF3", hydrogens: undefined },
    { element: "O\u2022", hydrogens: undefined }
  ];
  const cases = labels.flatMap((label) => (["single", "double", "dative"] as const).flatMap((kind) =>
    [18, 21, 24, 30, 64].flatMap((length) => [0, 90, 180, 270, 45].map((angle) => [label, kind, length, angle] as const))));

  it.each(cases)("keeps a %s bond to %j visible at %d px and %d degrees", (label, kind, length, angle) => {
    const { layout, measured } = connectivityBond(label, kind, length, angle);
    const where = `${label.element} ${kind} ${length} px ${angle} degrees`;
    expect(measured, where).toBeCloseTo(length, 1);
    const backgrounds = layout.atoms.flatMap((atom) => atom.backgrounds ?? []);
    const letterInk = layout.atoms.flatMap((atom) => annotationLetterInk({ x: atom.sx, y: atom.sy, element: atom.element }, atom.hetero, FONT));
    for (const line of layout.bonds[3]!.lines) {
      const lengthOnScreen = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
      const pieces = layout.bonds[3]!.clearOfLetters ? [[0, lengthOnScreen] as [number, number]] : visiblePieces(line, backgrounds);
      expect(pieceLength(pieces), where).toBeGreaterThan(0.05);
      if (!layout.bonds[3]!.clearOfLetters) for (const [from, to] of pieces) for (let step = 0; step <= Math.ceil((to - from) / 0.1); step++) {
        const at = from + (to - from) * step / Math.max(1, Math.ceil((to - from) / 0.1));
        const x = line.x1 + (line.x2 - line.x1) * at / lengthOnScreen, y = line.y1 + (line.y2 - line.y1) * at / lengthOnScreen;
        expect(letterInk.some((box) => x > box.x + 1e-7 && x < box.x + box.width - 1e-7 &&
          y > box.y + 1e-7 && y < box.y + box.height - 1e-7), where).toBe(false);
      }
      const dash = layout.bonds[3]!.dash;
      if (dash) {
        const [dashLength, gap] = dash.split(" ").map(Number) as [number, number];
        const offset = layout.bonds[3]!.dashOffset ?? 0;
        let visibleDashes = 0;
        for (let start = -offset; start < Math.hypot(line.x2 - line.x1, line.y2 - line.y1); start += dashLength + gap) {
          const visible = pieces.flatMap(([p, q]): [number, number][] => [
            [Math.max(p, start), Math.min(q, start + dashLength)]
          ]).filter(([p, q]) => q > p);
          if (pieceLength(visible) > Math.min(0.05, dashLength / 4)) visibleDashes += 1;
        }
        expect(visibleDashes, where).toBeGreaterThan(0);
      }
    }
  });

  it("keeps dashes between O\u2212 and Pd on a 24 px dative bond", () => {
    const { layout, measured } = connectivityBond({ element: "Pd", hydrogens: undefined }, "dative", 24, 0,
      { element: "O\u2212", hydrogens: undefined });
    expect(measured).toBeCloseTo(24, 1);
    const bond = layout.bonds[3]!;
    const backgrounds = layout.atoms.flatMap((atom) => atom.backgrounds ?? []);
    const line = bond.lines[0]!;
    const lengthOnScreen = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
    const pieces = bond.clearOfLetters ? [[0, lengthOnScreen] as [number, number]] : visiblePieces(line, backgrounds);
    expect(pieceLength(pieces)).toBeGreaterThan(0.05);
    expect(bond.dash).toBeDefined();
    expect(bond.clearOfLetters).toBe(true);
    expect(bond.dashOffset).toBeUndefined();
  });

  it("covers a two-letter symbol to its ink edges without changing a one-letter disc", () => {
    for (const element of ["O", "Pd"]) {
      const { layout } = connectivityBond({ element, hydrogens: undefined }, "single", 64, 0);
      const atom = layout.atoms[4]!;
      const [background] = atom.backgrounds!;
      expect(background?.kind).toBe("circle");
      if (background?.kind !== "circle") continue;
      if (element === "O") {
        expect(background.r).toBeCloseTo(8 * FONT / 15, 9);
        continue;
      }
      for (const box of annotationLetterInk({ x: atom.sx, y: atom.sy, element }, atom.hetero, FONT)) {
        for (const [x, y] of [[box.x, box.y], [box.x + box.width, box.y], [box.x, box.y + box.height], [box.x + box.width, box.y + box.height]]) {
          expect(Math.hypot(x! - atom.sx, y! - atom.sy)).toBeLessThanOrEqual(background.r + 1e-9);
        }
      }
    }
  });
});
