import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { layoutModel3D, model3DFrame, type Model3DInput, type Model3DLayout } from "../index";
import { fixture } from "./fixtures";
import { scene } from "./rays";
import { modelSvg } from "./svg";

function molecule(elements: string[], points: number[][], bonds: Model3DInput["bonds"]): Model3DInput {
  const atoms = elements.map((element, i) => {
    const [x, y = 0, z = 0] = points[i];
    return { id: String(i), element, position: { x, y, z } };
  });
  return { ...fixture("ethanol"), atoms, bonds };
}

const around = <T,>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));

// Atoms whose joint no single bond provides.
const joints = {
  benzene: molecule(Array<string>(6).fill("C"),
    around(6, i => [1.39 * Math.cos(i * Math.PI / 3), 1.39 * Math.sin(i * Math.PI / 3)]),
    around(6, i => i).map(i => ({ a: String(i), b: String((i + 1) % 6), order: "aromatic" }))),
  allene: molecule(["C", "C", "C"], [[-1.31], [0], [1.31]],
    [{ a: "0", b: "1", order: "double" }, { a: "1", b: "2", order: "double" }]),
  crowded: molecule(["Cr", "O", "O", "O", "O"],
    [[0], [0.93, 0.93, 0.93], [0.93, -0.93, -0.93], [-0.93, 0.93, -0.93], [-0.93, -0.93, 0.93]],
    [1, 2, 3, 4].map(i => ({ a: "0", b: String(i), order: "double" })))
};

const examples = {
  ethanol: fixture("ethanol"), caffeine: fixture("caffeine"), ibuprofen: fixture("ibuprofen"),
  drawnH: molecule(["O", "H"], [[0], [0.96]], [{ a: "0", b: "1", order: "single" }]),
  bridgingH: molecule(["B", "H", "B"], [[-0.9], [0, 0.96], [0.9]],
    [{ a: "0", b: "1", order: "single" }, { a: "1", b: "2", order: "single" }]),
  cyclopropane: molecule(["C", "C", "C"], [[-0.75], [0.75], [0, 0.75 * Math.sqrt(3)]],
    [0, 1, 2].map(i => ({ a: String(i), b: String((i + 1) % 3), order: "single" }))),
  ...joints,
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

function checkHits(input: Model3DInput, layout: Model3DLayout) {
  const hits = new Set(layout.atoms.map(h => h.id));
  if (input.atoms.every(a => hits.has(a.id))) return;
  const { front, spheres, camera } = scene(input);
  for (const [index, p] of spheres.entries()) {
    if (hits.has(p.id)) continue;
    const missing = () => new Error("Missing hit for atom " + p.id + " at morph " + input.morph);
    if (input.settings?.style !== "space-filling" || layout.fragments.some(f => f.key === "atom-" + index)) {
      throw missing();
    }
    const scale = 1 / (1 - camera.strength * p.z);
    // A missing sphere must be covered along every sampled ray across its disc.
    for (let y = -10; y <= 10; y++) for (let x = -10; x <= 10; x++) {
      if (front((p.x + p.radius * x / 9) * scale, (p.y + p.radius * y / 9) * scale) === index) throw missing();
    }
  }
}

// Compare atoms, or the bonds that carry their opacity in stick models.
// Ball-and-stick caps crossfade between separate paths.
function opacityChange(a: Model3DLayout, b: Model3DLayout, stick: boolean) {
  const prefix = stick ? "bond-" : "atom-";
  const before = new Map(a.fragments.map(f => [f.key, Number(f.attrs.opacity ?? 1)]));
  let delta = 0;
  for (const f of b.fragments) {
    if (!f.key.startsWith(prefix)) continue;
    const opacity = before.get(f.key);
    if (opacity !== undefined) delta = Math.max(delta, Math.abs(opacity - Number(f.attrs.opacity ?? 1)));
  }
  return delta;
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

it("keeps both halves of a tilted single bond opaque away from the end caps", () => {
  const input = molecule(["C", "C"], [[-0.77], [0.77]], [{ a: "0", b: "1", order: "single" }]);
  for (const style of ["ball-stick", "stick", "wireframe"] as const) {
    for (let angle = 0.25; angle < 1.25; angle += 0.01) {
      const rotation = { w: Math.cos(angle / 2), x: 0, y: Math.sin(angle / 2), z: 0 };
      const { fragments } = layoutModel3D({ ...input, settings: { style }, view: { ...input.view, rotation } });
      const halves = fragments.filter(f => f.key.startsWith("bond-"));
      expect(halves).toHaveLength(2);
      expect(halves.map(f => f.attrs.opacity ?? 1), style + " at " + angle).toEqual([1, 1]);
    }
  }
});

// The raster above is too coarse to show a joint, so look closely as two bonds trade places as the longest.
// Only the joint is drawn: at these symmetric views, separate pieces also trade places in depth.
for (const [name, center, first, second] of [["benzene", "0", "1", "5"], ["allene", "1", "0", "2"],
  ["crowded", "0", "1", "2"]] as const) {
  it("keeps the " + name + " joint still when two bonds look equally long", () => {
    const input = joints[name];
    let moments = 0;
    for (const look of ["flat", "glossy"] as const) for (const perspective of [0, 1]) {
      function frame(t: number) {
        const s = Math.sin(t / 2) / Math.hypot(0.3, 1, 0.5);
        const rotation = { w: Math.cos(t / 2), x: 0.3 * s, y: s, z: 0.5 * s };
        const layout = layoutModel3D({ ...input, settings: { style: "stick", look, perspective },
          view: { ...input.view, rotation, unitsPerAngstrom: 400 } });
        const at = (id: string) => layout.atoms.find(a => a.id === id)!;
        const p = at(center), length = (id: string) => Math.hypot(at(id).x - p.x, at(id).y - p.y);
        const own = (key: string) => new RegExp("^atom-" + center + "(-|$)").test(key);
        const fragments = layout.fragments.flatMap(f => f.key === "defs" || own(f.key) ? [f]
          : f.key === "rim" ? [{ ...f, children: f.children.filter(c => c.kind === "element" && own(c.key)) }] : []);
        const bounds = { x: p.x - 96, y: p.y - 96, width: 192, height: 192 };
        return { difference: length(first) - length(second), pixels: () =>
          new Resvg(modelSvg({ ...layout, fragments, bounds }), { font: { loadSystemFonts: false } }).render().pixels };
      }
      for (let i = 0; i < 48; i++) {
        let low = 0.01 + i * Math.PI / 24, high = low + Math.PI / 24;
        const sign = Math.sign(frame(low).difference);
        if (sign === Math.sign(frame(high).difference)) continue;
        while (high - low > 1e-9) {
          const mid = (low + high) / 2;
          if (Math.sign(frame(mid).difference) === sign) low = mid;
          else high = mid;
        }
        const a = frame(low).pixels(), b = frame(high).pixels();
        // A color may round one step either way; a moved edge changes by far more.
        let changed = 0;
        for (let j = 0; j < a.length; j++) if (Math.abs(a[j] - b[j]) > 8) changed++;
        expect(changed, [look, perspective, low].join(" ")).toBeLessThan(8);
        moments++;
      }
    }
    expect(moments).toBeGreaterThanOrEqual(4);
  });
}

const dense = Number(process.env.MODEL_STEPS ?? 0);
const samples = dense || 24;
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
            const source = { ...input, settings, view: { ...input.view, rotation },
              morph: axis === "morph" ? t : 1 };
            const layout = layoutModel3D(source);
            checkHits(source, layout);
            return { t, layout, pixels: raster(layout, span) };
          }
          function compare(a: ReturnType<typeof frame>, b: ReturnType<typeof frame>, level = 0) {
            const step = b.t - a.t;
            const delta = motion(a.layout, b.layout);
            const opacity = axis === "morph" ? opacityChange(a.layout, b.layout, style === "stick") : 0;
            let ink = 0;
            for (let i = 0; i < a.pixels.length; i++) ink += Math.abs(a.pixels[i] - b.pixels[i]);
            ink /= 4 * 255;
            // Allow for path rounding and antialiasing at the pixel grid.
            const limit = 1 + (style === "wireframe" ? 400 : 950) * step;
            if (delta <= 0.005 + 3 * span * step && ink <= limit && opacity <= 0.05 + 3.75 * step) return;
            if (level === 16 || step < 1e-7) {
              errors.push([look, perspective, axis, a.t, b.t, delta, ink, opacity].join(" "));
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
            const angles = dense || 5;
            for (let i = 0; i < angles; i++) {
              const t = (axis === "x" ? 0.452928 : axis === "y" ? Math.PI / 2 : -Math.atan(0.42 / 0.38))
                + i * 2 * Math.PI / angles;
              const mid = frame(t);
              if (previous && dense) compare(previous, mid);
              previous = mid;
              if (!dense && i > 0) {
                compare(mid, frame(t + 0.005));
                continue;
              }
              const left = frame(t - 1e-6), right = frame(t + 1e-6);
              compare(left, mid);
              compare(mid, right);
              if (!dense) compare(right, frame(t + 0.01));
            }
          }
        }
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      expect(errors).toEqual([]);
    }, dense ? 300_000 : 30_000);
  }
}
