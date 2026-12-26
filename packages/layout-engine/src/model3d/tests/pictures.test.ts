import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { createModel3DProjection, layoutModel3D, type Model3DSettings } from "@chemdraft/layout-engine/model3d";
import type { PageSvgElementFragment as Shape, PageSvgFragment } from "../../index";
import { measureTextRun } from "../../textMetrics";
import { fixture } from "./fixtures";
import { modelSvg } from "./svg";

const pictures = {
  ethanol: { atomLabels: "heteroatoms", background: "card" },
  caffeine: {},
  ibuprofen: { style: "stick", look: "glossy" },
  large: { style: "wireframe" }
} satisfies Record<string, Partial<Model3DSettings>>;

for (const name of Object.keys(pictures) as (keyof typeof pictures)[]) {
  it("draws " + name, async () => {
    const input = fixture(name, pictures[name]);
    const layout = layoutModel3D(input);
    expect(layout.atoms).toHaveLength(name === "large" ? 196 : input.atoms.length);
    await expect(modelSvg(layout)).toMatchFileSnapshot("./pictures/" + name + ".svg");
  });
}

function elements(fragments: PageSvgFragment[]): Shape[] {
  return fragments.flatMap(f => f.kind === "element" ? [f, ...elements(f.children)] : []);
}

it("emits stable data and resolves all gradient references locally", () => {
  const ids = new Set<string>();
  for (const idPrefix of ["mol_1", "mol_2"]) {
    const input = { ...fixture("ibuprofen"), idPrefix };
    const layout = layoutModel3D(input);
    expect(layoutModel3D(input)).toEqual(layout);
    const shapes = elements(layout.fragments);
    const localIds = new Set<string>();
    for (const { attrs, tag } of shapes) {
      if (!tag.endsWith("Gradient")) continue;
      expect(attrs.gradientUnits).toBe("userSpaceOnUse");
      const id = String(attrs.id);
      expect(id.startsWith(idPrefix)).toBe(true);
      expect(ids.has(id)).toBe(false);
      ids.add(id);
      localIds.add(id);
    }
    for (const { attrs } of shapes) {
      if (String(attrs.fill).startsWith("url(")) expect(localIds.has(String(attrs.fill).slice(5, -1))).toBe(true);
    }
  }
  expect(ids.size).toBeGreaterThan(66);
});

it("uses the drag projection for the centers and depths of the drawn atoms", () => {
  const input = fixture("caffeine", { perspective: 1 });
  const camera = createModel3DProjection(input);
  const layout = layoutModel3D(input);
  for (const atom of input.atoms) {
    const p = layout.atoms.find(a => a.id === atom.id)!;
    expect(p).toMatchObject(camera.project(atom.position));
    expect(layout.fragments.find(f => f.key === "atom-" + input.atoms.indexOf(atom))?.attrs)
      .toMatchObject({ cx: p.x, cy: p.y, r: p.radius });
  }
});

it.each(["ball-stick", "stick", "wireframe", "space-filling"] as const)("contains every %s shape", style => {
  for (const background of ["none", "card"] as const) {
    const input = fixture("ibuprofen", { style, perspective: 1, atomLabels: "all", background });
    const { fragments, bounds } = layoutModel3D(input);
    function inside(x: number, y: number, rx: number, ry = rx) {
      const margin = Math.min(x - rx - bounds.x, y - ry - bounds.y,
        bounds.x + bounds.width - x - rx, bounds.y + bounds.height - y - ry);
      expect(margin).toBeGreaterThanOrEqual(-1e-8);
    }
    function visit({ attrs, tag, children }: Shape, inherited = 0) {
      const stroke = attrs.stroke === "none" ? 0 : Number(attrs["stroke-width"] ?? inherited) / 2;
      if (tag === "circle") inside(Number(attrs.cx), Number(attrs.cy), Number(attrs.r) + stroke);
      if (tag === "rect") {
        inside(Number(attrs.x), Number(attrs.y), stroke);
        inside(Number(attrs.x) + Number(attrs.width), Number(attrs.y) + Number(attrs.height), stroke);
      }
      if (tag === "line") {
        inside(Number(attrs.x1), Number(attrs.y1), stroke);
        inside(Number(attrs.x2), Number(attrs.y2), stroke);
      }
      if (tag === "path") {
        // Cubic control points may lie outside the ink.
        let x = 0, y = 0;
        for (const [, command, coords] of String(attrs.d).matchAll(/([MLC])([^MLCZ]+)/g)) {
          const p = coords.trim().split(" ").map(Number);
          if (command === "C") {
            for (let j = 1; j < 32; j++) {
              const t = j / 32, u = 1 - t;
              const at = (start: number, i: number) => start * u ** 3 + 3 * p[i] * t * u ** 2
                + 3 * p[i + 2] * t ** 2 * u + p[i + 4] * t ** 3;
              inside(at(x, 0), at(y, 1), stroke);
            }
          }
          x = p[p.length - 2];
          y = p[p.length - 1];
          inside(x, y, stroke);
        }
      }
      if (tag === "text" && children[0].kind === "text") {
        const size = Number(attrs["font-size"]);
        const width = measureTextRun(children[0].text, { fontSizePx: size, fontWeight: 700 });
        inside(Number(attrs.x), Number(attrs.y) - 0.35 * size, width / 2 + stroke, size / 2 + stroke);
      }
      for (const child of children) if (child.kind === "element") visit(child, stroke * 2);
    }
    for (const fragment of fragments) visit(fragment);
  }
}, 30_000);

it("shows paper through both flat triple gaps and meets the adjacent stick flush", () => {
  const input = fixture("ethanol", { style: "stick", perspective: 0 });
  const atoms = [-2, 0, 2].map(x => ({ id: String(x), element: "C", position: { x, y: 0, z: 0 } }));
  for (const units of [16, 40, 160]) {
    const view = { ...input.view, rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: units };
    const layout = layoutModel3D({ ...input, view, atoms, bonds: [
      { a: "-2", b: "0", order: "single" }, { a: "0", b: "2", order: "triple" }
    ] });
    layout.bounds = { x: 4, y: 4, width: 592, height: 472 };
    const { pixels } = new Resvg(modelSvg(layout), { font: { loadSystemFonts: false } }).render();
    const alpha = (x: number, y: number) => pixels[((240 + y) * 600 + 300 + x) * 4 + 3];
    for (const side of [-1, 1]) {
      expect(alpha(units, Math.floor(side * units / 16))).toBeLessThan(160);
    }
    const height = (x: number) => Array.from({ length: units }, (_, y) => alpha(x, y)).reverse().findIndex(a => a > 0);
    expect(height(units)).toBe(height(-units));
  }
});

it("keeps the same end-on stick silhouette through the view axis", () => {
  const input = fixture("ethanol", { style: "stick", perspective: 1 });
  const view = { ...input.view, rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 100 };
  for (const order of ["single", "double", "triple"] as const) {
    function frame(x: number) {
      const atoms = [{ id: "a", element: "C", position: { x, y: 0, z: -1 } },
        { id: "b", element: "N", position: { x: 0, y: 0, z: 1 } }];
      const layout = layoutModel3D({ ...input, atoms, view, bonds: [{ a: "a", b: "b", order }] });
      layout.bounds = { x: 264, y: 204, width: 72, height: 72 };
      return new Resvg(modelSvg(layout), { font: { loadSystemFonts: false } }).render().pixels;
    }
    const axial = frame(0);
    for (const offset of [-1e-6, 1e-6]) {
      const pixels = frame(offset);
      expect(pixels.every((p, i) => Math.abs(p - axial[i]) < 2)).toBe(true);
    }
  }
});

it("blends the exposed end of a ball-stick bond across the rim", () => {
  const input = fixture("ethanol", { style: "ball-stick", perspective: 0 });
  const atoms = [-0.75, 0.75].map((x, i) => ({ id: String(i), element: i ? "O" : "C", position: { x, y: 0, z: 0 } }));
  function frame(t: number) {
    const rotation = { w: Math.cos(t / 2), x: 0, y: Math.sin(t / 2), z: 0 };
    const layout = layoutModel3D({ ...input, view: { ...input.view, rotation }, atoms,
      bonds: [{ a: "0", b: "1", order: "single" }] });
    layout.bounds = { x: 224, y: 164, width: 152, height: 152 };
    return new Resvg(modelSvg(layout), {
      font: { loadSystemFonts: false }, fitTo: { mode: "width", value: 240 }
    }).render().pixels;
  }
  for (const height of [0.1, 0.2, 0.3]) {
    const t = Math.asin(height / 1.5);
    const a = frame(t - 1e-7), b = frame(t + 1e-7);
    expect(a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0)).toBeLessThan(1020);
  }
});

it("keeps the stick caps when hydrogen depths first separate from their parents", () => {
  const input = fixture("ethanol", { style: "stick", perspective: 1 });
  const frame = (morph: number) => layoutModel3D({ ...input, morph }).fragments
    .filter(f => f.key.startsWith("bond-") && f.attrs.opacity === undefined).map(f => f.attrs.d);
  expect(frame(0.00001)).toEqual(frame(0));
});
