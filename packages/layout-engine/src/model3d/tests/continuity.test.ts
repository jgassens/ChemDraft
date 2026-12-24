import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { layoutModel3D, model3DFrame, type Model3DInput, type Model3DLayout } from "../index";
import { fixture } from "./fixtures";
import { modelSvg } from "./svg";

function molecule(elements: string[], points: number[][], bonds: Model3DInput["bonds"]): Model3DInput {
  const atoms = elements.map((element, i) => {
    const [x, y = 0, z = 0] = points[i];
    return { id: String(i), element, position: { x, y, z } };
  });
  return { ...fixture("ethanol"), atoms, bonds };
}

const examples = {
  ethanol: fixture("ethanol"), caffeine: fixture("caffeine"), ibuprofen: fixture("ibuprofen"),
  cyclopropane: molecule(["C", "C", "C"], [[-0.75], [0.75], [0, 0.75 * Math.sqrt(3)]],
    [0, 1, 2].map(i => ({ a: String(i), b: String((i + 1) % 3), order: "single" }))),
  allene: molecule(["C", "C", "C"], [[-1.31], [0], [1.31]],
    [{ a: "0", b: "1", order: "double" }, { a: "1", b: "2", order: "double" }]),
  acetonitrile: molecule(["C", "C", "N"], [[-1.46], [0], [1.16]],
    [{ a: "0", b: "1", order: "single" }, { a: "1", b: "2", order: "triple" }]),
  atom: molecule(["C"], [[0]], []),
  salt: molecule(["Cs", "Cl"], [[-1.65], [1.65]], [{ a: "0", b: "1", order: "ionic" }])
};

function raster(layout: Model3DLayout, span: number) {
  const bounds = { x: 304 - span, y: 244 - span, width: span * 2 - 8, height: span * 2 - 8 };
  return new Resvg(modelSvg({ ...layout, bounds }), {
    font: { loadSystemFonts: false }, fitTo: { mode: "width", value: 80 }
  }).render().pixels;
}

function motion(a: Model3DLayout, b: Model3DLayout) {
  const p = a.bounds, q = b.bounds;
  let delta = Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y),
    Math.abs(p.width - q.width), Math.abs(p.height - q.height));
  for (const hit of a.atoms) {
    const next = b.atoms.find(h => h.id === hit.id);
    if (next) delta = Math.max(delta, Math.abs(hit.x - next.x), Math.abs(hit.y - next.y),
      Math.abs(hit.radius - next.radius), Math.abs(hit.depth - next.depth) * 52,
      Math.abs((hit.minorRadius ?? hit.radius) - (next.minorRadius ?? next.radius)));
  }
  return delta;
}

const dense = Number(process.env.MODEL_STEPS ?? 0);
const samples = dense || 14;
for (const [name, input] of Object.entries(examples)) {
  const span = model3DFrame(input.atoms).reach * 70 + 80;
  for (const style of ["ball-stick", "stick", "wireframe", "space-filling"] as const) {
    it(name + " moves continuously in " + style, async () => {
      const errors: string[] = [];
      for (const look of ["flat", "glossy"] as const) for (const perspective of [0, 0.2, 1]) {
        const settings = { style, look, perspective };
        for (const axis of ["x", "y", "z", "morph"] as const) {
          function frame(t: number) {
            const rotation = axis === "morph" ? input.view.rotation
              : { w: Math.cos(t / 2), x: 0, y: 0, z: 0, [axis]: Math.sin(t / 2) };
            const layout = layoutModel3D({ ...input, settings, view: { ...input.view, rotation },
              morph: axis === "morph" ? t : 1 });
            return { t, layout, pixels: raster(layout, span) };
          }
          function compare(a: ReturnType<typeof frame>, b: ReturnType<typeof frame>, level = 0) {
            const step = b.t - a.t;
            const delta = motion(a.layout, b.layout);
            let ink = 0;
            for (let i = 0; i < a.pixels.length; i++) ink += Math.abs(a.pixels[i] - b.pixels[i]);
            ink /= 4 * 255;
            // Allow for path rounding and antialiasing at the pixel grid.
            if (delta <= 0.005 + 3 * span * step && ink <= 3 + 5000 * step) return;
            if (level === 16 || step < 1e-7) {
              errors.push([look, perspective, axis, a.t, b.t, delta, ink].join(" "));
              return;
            }
            const mid = frame((a.t + b.t) / 2);
            compare(a, mid, level + 1);
            compare(mid, b, level + 1);
          }
          if (axis === "morph") {
            let prev = frame(0);
            compare(prev, frame(0.00001));
            for (let i = 1; i <= samples; i++) {
              const next = frame(i / samples);
              compare(prev, next);
              prev = next;
            }
            compare(frame(0.99999), prev);
          } else {
            let previous;
            for (let i = 0; i < (dense || 1); i++) {
              const t = (axis === "x" ? 0.452928 : axis === "y" ? Math.PI / 2 : -Math.atan(0.42 / 0.38))
                + i * 2 * Math.PI / samples;
              const mid = frame(t);
              if (previous) compare(previous, mid);
              previous = mid;
              const left = frame(t - 1e-6), right = frame(t + 1e-6);
              compare(left, mid);
              compare(mid, right);
              if (!dense) compare(right, frame(t + 0.01));
            }
          }
        }
        if (dense) await new Promise(resolve => setTimeout(resolve, 0));
      }
      expect(errors).toEqual([]);
    }, dense ? 300000 : 20000);
  }
}
