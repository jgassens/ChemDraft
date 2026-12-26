import { expect, it } from "vitest";
import { element, elements } from "../elements";
import { layoutModel3D } from "../index";
import { measureTextRun } from "../../textMetrics";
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


it("uses a neutral color for an unknown stand-in, not its simulated element's", () => {
  const input = fixture("ethanol", { style: "wireframe", look: "flat", atomLabels: "none", depthFade: 0 });
  const atoms = [{ ...input.atoms[0]!, id: "unknown", element: "C", label: "R1", neutral: true }];
  const unknown = layoutModel3D({ ...input, atoms, bonds: [] });
  const plain = layoutModel3D({ ...input, atoms: atoms.map(({ neutral: _neutral, ...atom }) => atom), bonds: [] });
  const fill = (layout: typeof unknown) => layout.fragments.find(fragment => fragment.tag === "circle")!.attrs.fill;
  expect(fill(unknown)).toBe("#6b676f");
  expect(fill(unknown)).not.toBe(fill(plain));
});

it.each(["ball-stick", "stick", "wireframe", "space-filling"] as const)("outlines a neutral stand-in in %s, both looks and on both papers", style => {
  for (const look of ["flat", "glossy"] as const) for (const dark of [false, true]) {
    const input = fixture("ethanol", { style, look, atomLabels: "none", depthFade: 0 });
    const atoms = [{ ...input.atoms[0]!, id: "unknown", element: "C", label: "R", neutral: true }];
    const { fragments } = layoutModel3D({ ...input, atoms, bonds: [],
      view: { ...input.view, dark, paper: dark ? "#202428" : "#ffffff" } });
    const rim = dark ? "#e1e8ee" : "#1e2226";
    expect(fragments.some(fragment => fragment.key.startsWith("atom-0") && fragment.attrs.stroke === rim)).toBe(true);
  }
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
