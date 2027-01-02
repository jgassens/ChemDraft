import { expect, it } from "vitest";
import { element, elements } from "../elements";
import { layoutModel3D } from "../index";
import { measureTextRun } from "../../textMetrics";
import { ATOM_LABEL_CHARGE_SIGN_SCALE, atomLabelChargeSignRaiseEm } from "../../chargeSign";
import type { PageSvgElementFragment } from "../../index";
import { fixture } from "./fixtures";

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(start => {
    const c = parseInt(hex.slice(start, start + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

it.each([false, true])("keeps contrasting element labels through depth and rotation (dark %s)", dark => {
  const input = fixture("caffeine");
  const paper = dark ? "#202428" : "#ffffff";
  const atoms = Object.keys(elements).flatMap((symbol, i) => [-1, 1].map(z => ({
    id: symbol + z, element: symbol, position: { x: (i - 20) * 8, y: z * 5, z: z * 100 }
  })));
  for (const style of ["ball-stick", "space-filling", "stick", "wireframe"] as const) {
    const colors = new Map<string, string>();
    for (const depthFade of [0, 0.35, 1]) for (const w of [0, 1]) {
      const view = { ...input.view, dark, paper, pivot: { x: 0, y: 0, z: 0 }, reach: 104,
        rotation: { w, x: 1 - w, y: 0, z: 0 } };
      const settings = { style, atomLabels: "all", perspective: 0, depthFade } as const;
      const { fragments } = layoutModel3D({ ...input, view, atoms, bonds: [], settings });
      const labels = fragments.filter(f => f.key.endsWith("-label"));
      expect(labels).toHaveLength(atoms.length);
      for (const label of labels) {
        // The halo text, then the letter over it.
        const [below, above] = label.children;
        if (below?.kind !== "element" || above?.kind !== "element" || above.children[0]?.kind !== "text") throw new Error("Missing label");
        const symbol = above.children[0].text;
        const attrs = below.attrs;
        const ink = String(above.attrs.fill), halo = String(attrs.stroke);
        const pair = ink + halo;
        expect(pair, symbol).toBe(colors.get(symbol) ?? pair);
        colors.set(symbol, pair);
        const ball = style === "ball-stick" || style === "space-filling";
        const base = "#" + element(symbol, style, dark).color.toString(16).padStart(6, "0");
        expect(contrast(ink, ball ? base : paper), symbol).toBeGreaterThanOrEqual(4.5);
        expect(contrast(ink, halo), symbol).toBeGreaterThanOrEqual(4.5);
        if (contrast(ink, paper) < 4.5) {
          expect(Number(attrs["stroke-width"])).toBeGreaterThanOrEqual(0.2 * Number(attrs["font-size"]));
        }
      }
    }
  }
});


function shapes(fragments: readonly PageSvgElementFragment[]): PageSvgElementFragment[] {
  return fragments.flatMap(fragment => [fragment, ...shapes(fragment.children.filter((child): child is PageSvgElementFragment => child.kind === "element"))]);
}

it("labels a charged carbon or hydrogen with its sign under the default labels, and only that", () => {
  const input = fixture("ethanol", { atomLabels: "heteroatoms", chargeHalo: "off" });
  const atoms = input.atoms.map(atom => atom.id === "1" ? { ...atom, formalCharge: 1 } : atom.id === "4" ? { ...atom, formalCharge: -2 } : atom);
  const labelled = (atomLabels: "none" | "heteroatoms" | "all") =>
    layoutModel3D({ ...input, atoms, settings: { ...input.settings, atomLabels } }).fragments
      .filter(f => f.key.endsWith("-label")).map(f => f.key);
  const text = (key: string) => shapes(layoutModel3D({ ...input, atoms }).fragments.filter(f => f.key === key))
    .filter(shape => shape.key.includes("-ink-")).map(ink => ink.children[0]?.kind === "text" ? ink.children[0].text : "").join("");
  const keys = labelled("heteroatoms");
  // The charged carbon (atom-0) and charged hydrogen (atom-3) and the oxygen; the uncharged carbon (atom-1) has none.
  expect(keys).toContain("atom-0-label");
  expect(keys).toContain("atom-3-label");
  expect(keys).toContain("atom-2-label");
  expect(keys).not.toContain("atom-1-label");
  expect(keys).toHaveLength(3);
  expect(text("atom-0-label")).toBe("C+");
  expect(text("atom-3-label")).toBe("H2-");
  expect(labelled("none")).toEqual([]);
  expect(labelled("all")).toHaveLength(input.atoms.length);
});

/** Ethanol with its first carbon standing in for an unknown group. */
function standIn(style: "ball-stick" | "stick" | "wireframe" | "space-filling", look: "flat" | "glossy", dark: boolean,
  extra: Partial<Parameters<typeof fixture>[1]> = {}) {
  const input = fixture("ethanol", { style, look, atomLabels: "none", ...extra });
  const atoms = input.atoms.map((atom, index) => index === 0 ? { ...atom, label: "R1", neutral: true } : atom);
  return layoutModel3D({ ...input, atoms, view: { ...input.view, dark, paper: dark ? "#202428" : "#ffffff" } });
}

const ink = "#e040b8";

it("keeps the stand-in's ink clear on light and dark paper and on either card", () => {
  for (const paper of ["#ffffff", "#f4f6f8", "#202428", "#323639"]) expect(contrast(ink, paper), paper).toBeGreaterThanOrEqual(3);
});

it.each(["ball-stick", "space-filling"] as const)("draws an unknown stand-in in %s as a hollow ball with a dashed outline", style => {
  for (const look of ["flat", "glossy"] as const) for (const dark of [false, true]) for (const background of ["none", "card"] as const) {
    const paper = background === "card" ? (dark ? "#323639" : "#f4f6f8") : dark ? "#202428" : "#ffffff";
    const { fragments } = standIn(style, look, dark, { depthFade: 0, background, perspective: 1 });
    const ball = fragments.find(fragment => fragment.key === "atom-0")!;
    // Filled with the paper, so what is behind it stays hidden, and never glossed.
    expect(ball.attrs.fill, `${look} ${dark} ${background}`).toBe(paper);
    const outline = style === "space-filling" ? fragments.find(fragment => fragment.key === "atom-0-rim")! : ball;
    expect(outline.attrs.stroke).toBe(ink);
    expect(String(outline.attrs["stroke-dasharray"])).toMatch(/^[\d.]+ [\d.]+$/);
    if (style === "space-filling") expect(outline.attrs.fill).toBe("none");
    // The other atoms keep their element colors and shading.
    expect(String(fragments.find(fragment => fragment.key === "atom-1")!.attrs.fill)).toMatch(/^url\(#/);
    expect(fragments.find(fragment => fragment.key === "atom-0-label")).toBeDefined();
  }
});

it.each(["stick", "wireframe"] as const)("draws an unknown stand-in in %s as dashed bond halves in one ink, with its label at the atom", style => {
  for (const look of ["flat", "glossy"] as const) for (const dark of [false, true]) {
    const layout = standIn(style, look, dark, { depthFade: 0 });
    const all = shapes(layout.fragments);
    expect(all.some(shape => shape.key === "atom-0" || shape.key.startsWith("atom-0-"))
      && !all.some(shape => shape.key === "atom-0")).toBe(true);
    // Ethanol's first carbon has four bonds: to the other carbon and three hydrogens. A half split at depth crossings
    // keeps one key and adds "-part" pieces.
    const halves = all.filter(shape => shape.attrs["stroke-dasharray"] !== undefined);
    expect(new Set(halves.map(half => half.key.replace(/-part\d+$/, ""))).size).toBe(4);
    for (const half of halves) {
      expect(half.tag).toBe("line");
      expect(half.attrs.stroke).toBe(ink);
    }
    const label = layout.fragments.find(fragment => fragment.key === "atom-0-label")!;
    const at = layout.atoms.find(atom => atom.id === "1")!;
    const letters = label.children.filter((child): child is PageSvgElementFragment => child.kind === "element");
    // Centered on the atom: the run centers straddle it, within the label's size.
    const xs = letters.map(letter => Number(letter.attrs.x)), size = Number(letters[0]!.attrs["font-size"]);
    expect(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - at.x)).toBeLessThan(0.25 * size);
    expect(Math.min(...xs)).toBeLessThan(at.x);
    expect(Math.max(...xs)).toBeGreaterThan(at.x);
    // No other shape takes the stand-in's ink.
    expect(all.filter(shape => shape.attrs.stroke === ink || shape.attrs.fill === ink)).toHaveLength(halves.length);
  }
});

it.each(["stick", "wireframe"] as const)("splits a sloping stand-in half like any other, its dashes running on across the pieces in %s", style => {
  // A long sloping bond from a stand-in, passing behind another bond near its far end (layout.test.ts's crossing).
  const base = fixture("ethanol");
  const at = (id: string, x: number, y: number, z: number, more = {}) => ({ id, element: "C", position: { x, y, z }, ...more });
  const atoms = [at("a", -4, 0, -4, { label: "R", neutral: true }), at("b", 4, 0, 4), at("c", -3, -2, -2.2), at("d", -3, 2, -2.2)];
  const layout = layoutModel3D({ ...base, atoms, bonds: [{ a: "a", b: "b", order: "single" }, { a: "c", b: "d", order: "single" }],
    settings: { style, atomLabels: "none", depthFade: 0, perspective: 0 } });
  const pieces = shapes(layout.fragments).filter(shape => shape.attrs["stroke-dasharray"] !== undefined);
  // The plain atom's half is split here too, so the stand-in's is split as any half would be.
  expect(pieces.length).toBeGreaterThan(1);
  const first = pieces.find(piece => !/-part\d+$/.test(piece.key))!;
  expect(pieces.every(piece => piece.key.replace(/-part\d+$/, "") === first.key)).toBe(true);
  const [dash, gap] = String(first.attrs["stroke-dasharray"]).split(" ").map(Number);
  const pitch = dash! + gap!;
  const point = (piece: PageSvgElementFragment, end: 1 | 2) => ({ x: Number(piece.attrs["x" + end]), y: Number(piece.attrs["y" + end]) });
  const middle = point(first, 1);
  let reach = Math.hypot(point(first, 2).x - middle.x, point(first, 2).y - middle.y);
  for (const piece of pieces) {
    if (piece === first) continue;
    const start = point(piece, 1);
    // Each piece starts where another ends, a whole number of dash pitches from the middle, so the pattern runs on.
    expect(pieces.some(other => Math.hypot(point(other, 2).x - start.x, point(other, 2).y - start.y) < 2e-3), piece.key).toBe(true);
    const steps = Math.hypot(start.x - middle.x, start.y - middle.y) / pitch;
    expect(steps, piece.key).toBeGreaterThan(0.5);
    expect(Math.abs(steps - Math.round(steps)), piece.key).toBeLessThan(0.01);
    reach = Math.max(reach, Math.hypot(point(piece, 2).x - middle.x, point(piece, 2).y - middle.y));
  }
  // Together the pieces cover the half from the middle to the stand-in.
  const ends = layout.atoms.filter(atom => atom.id === "a" || atom.id === "b");
  const halfLength = Math.hypot(ends[0]!.x - ends[1]!.x, ends[0]!.y - ends[1]!.y) / 2;
  expect(reach).toBeCloseTo(halfLength, 1);
});

it("fades the stand-in's ink with depth, as every other color", () => {
  const near = standIn("wireframe", "flat", false, { depthFade: 0 });
  const faded = standIn("wireframe", "flat", false, { depthFade: 1 });
  const strokes = (layout: typeof near) => shapes(layout.fragments).filter(shape => shape.attrs["stroke-dasharray"] !== undefined).map(shape => shape.attrs.stroke);
  expect(new Set(strokes(near))).toEqual(new Set([ink]));
  expect(strokes(faded).some(stroke => stroke !== ink)).toBe(true);
});

it.each(["ball-stick", "stick", "wireframe", "space-filling"] as const)("keeps a long stand-in label inside the %s bounds in both looks and on both papers", style => {
  for (const look of ["flat", "glossy"] as const) for (const dark of [false, true]) {
    const input = fixture("ethanol", { style, look, atomLabels: "none" });
    const label = "an unrecognized label that stays whole 1234567890";
    const { fragments, bounds } = layoutModel3D({ ...input,
      atoms: [{ ...input.atoms[0]!, id: "long", element: "C", label, neutral: true }], bonds: [],
      view: { ...input.view, dark, paper: dark ? "#202428" : "#ffffff" } });
    const group = fragments.find(fragment => fragment.key === "atom-0-label");
    expect(group).toBeDefined();
    const parts = group!.children.filter((child): child is PageSvgElementFragment => child.kind === "element");
    expect(parts.map(child => child.children[0]?.kind === "text" ? child.children[0].text : "").join("")).toBe(label + label);
    const inks = parts.filter(child => child.key.includes("-ink-"));
    for (const ink of inks) {
      const size = Number(ink.attrs["font-size"]);
      expect(size).toBeGreaterThan(0);
      const text = ink.children[0]?.kind === "text" ? ink.children[0].text : "";
      const half = measureTextRun(text, { fontSizePx: size / 2, fontWeight: 700 }) + Number(ink.attrs["stroke-width"] ?? 0) / 2;
      expect(Number(ink.attrs.x) - half).toBeGreaterThanOrEqual(bounds.x - 1e-6);
      expect(Number(ink.attrs.x) + half).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-6);
      expect(Number(ink.attrs.y) - size).toBeGreaterThanOrEqual(bounds.y - 1e-6);
      expect(Number(ink.attrs.y) + size).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-6);
    }
  }
});

it("sizes and raises every raised sign of a stand-in's label as a charge, not only the last", () => {
  const input = fixture("ethanol", { style: "ball-stick", atomLabels: "none" });
  const { fragments } = layoutModel3D({ ...input, bonds: [],
    atoms: [{ ...input.atoms[0]!, id: "group", element: "C", label: "N+Me3", neutral: true }] });
  const inks = shapes(fragments).filter(shape => shape.key.includes("-label-ink-"));
  const run = (text: string) => inks.find(ink => ink.children[0]?.kind === "text" && ink.children[0].text === text)!.attrs;
  const size = Number(run("N")["font-size"]), baseline = Number(run("N").y);
  expect(Number(run("+")["font-size"])).toBeCloseTo(size * ATOM_LABEL_CHARGE_SIGN_SCALE, 9);
  expect(Number(run("+").y)).toBeCloseTo(baseline - size * atomLabelChargeSignRaiseEm("+"), 9);
  expect(Number(run("3").y)).toBeGreaterThan(baseline);
});
