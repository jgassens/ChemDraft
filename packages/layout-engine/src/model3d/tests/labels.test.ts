import { expect, it } from "vitest";
import { element, elements } from "../elements";
import { layoutModel3D } from "../index";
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
