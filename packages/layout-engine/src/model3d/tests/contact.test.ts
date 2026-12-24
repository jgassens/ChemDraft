import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { createModel3DProjection, layoutModel3D, type Model3DAtom, type Model3DInput } from "../index";
import { modelSvg } from "./svg";

const atom = (id: string, element: string, x: number, y: number, z: number): Model3DAtom =>
  ({ id, element, position: { x, y, z } });
const view = { center: { x: 160, y: 160 }, pivot: { x: 0, y: 0, z: 0 }, reach: 3,
  rotation: { w: 1, x: 0, y: 0, z: 0 }, unitsPerAngstrom: 50, dark: false, paper: "#fff" };
const input: Model3DInput = { atoms: [], bonds: [], idPrefix: "contact", view };

it.each(["flat", "glossy"] as const)("shows only the nearest surface along each ray in %s", look => {
  const atoms = [atom("a", "C", -0.8, 0, 0), atom("b", "O", 0.8, 0, 0), atom("c", "H", 0, 1, 0.55),
    atom("d", "N", 0.2, 0.2, -2.3)];
  const radii = [1.7, 1.52, 1.1, 1.55];
  for (const perspective of [0, 1]) {
    const layout = layoutModel3D({ ...input, atoms, settings: { style: "space-filling", look, perspective } });
    expect(layout.fragments.some(f => f.key.endsWith("-rim"))).toBe(look === "flat");
    // Give each surface a distinct red channel, retaining the paths and paint order.
    for (const shape of layout.fragments) {
      const match = /^atom-(\d+)$/.exec(shape.key);
      if (match) shape.attrs.fill = "#" + (Number(match[1]) + 1) + "00000";
    }
    layout.bounds = { x: 4, y: 4, width: 312, height: 312 };
    const { pixels } = new Resvg(modelSvg(layout), { font: { loadSystemFonts: false } }).render();
    const k = createModel3DProjection({ atoms, view, settings: { perspective } }).strength;
    let checked = 0;
    for (let y = 50; y < 270; y += 5) for (let x = 50; x < 270; x += 5) {
      const u = (x + 0.5 - 160) / 50, v = (160 - y - 0.5) / 50;
      // Ray (u, v, 0) + z (-ku, -kv, 1).
      const hits = atoms.map(({ position: p }, i) => {
        const a = 1 + k * k * (u * u + v * v);
        const b = p.z + k * (u * (u - p.x) + v * (v - p.y));
        const c = (u - p.x) ** 2 + (v - p.y) ** 2 + p.z ** 2 - radii[i] ** 2;
        const disc = b * b - a * c;
        return { i, disc, z: (b + Math.sqrt(disc)) / a };
      });
      if (hits.some(h => Math.abs(h.disc) < 0.15)) continue;
      const [front, back] = hits.filter(h => h.disc > 0).sort((a, b) => b.z - a.z);
      if (!back || front.z - back.z < 0.12) continue;
      expect(pixels[(y * 320 + x) * 4], [x, y, perspective].join(",")).toBe(16 * (front.i + 1));
      checked++;
    }
    expect(checked).toBeGreaterThan(250);
  }
});

it("hides enclosed and coincident balls, including their labels", () => {
  const atoms = [atom("a", "H", 0, 0, 0.2), atom("b", "C", 0, 0, 0), atom("c", "C", 0, 0, 0)];
  const { fragments, atoms: hits } = layoutModel3D({ ...input, atoms,
    settings: { style: "space-filling", atomLabels: "all" } });
  expect(hits.map(hit => hit.id)).toEqual(["c"]);
  expect(fragments.map(f => f.key)).toEqual(["defs", "atom-2", "atom-2-rim", "atom-2-label"]);
});

it("handles a full contact circle and expands an unsafe fixed reach", () => {
  const atoms = [atom("a", "C", 0, 0, 0), atom("b", "H", 0, 0, 1)];
  const settings = { style: "space-filling", perspective: 0 } as const;
  const { fragments } = layoutModel3D({ ...input, atoms, settings });
  expect(String(fragments.find(f => f.key === "atom-0")?.attrs.d).match(/M/g)).toHaveLength(2);
  const close = layoutModel3D({ ...input, atoms, settings: { ...settings, perspective: 1 },
    view: { ...view, reach: 0.45 } });
  expect(JSON.stringify(close)).not.toMatch(/NaN|Infinity|null/);
});

it("matches hits to the tangent outline at full perspective, including off-axis spheres", () => {
  for (const x of [0, 1.3]) {
    const atoms = [atom("a", "C", x, 0, 0)];
    const settings = { style: "space-filling", perspective: 1 } as const;
    const camera = createModel3DProjection({ atoms, settings, view });
    const { atoms: [hit], fragments } = layoutModel3D({ ...input, atoms, settings });
    const k = camera.strength;
    const den = 1 - (1.7 * k) ** 2;
    expect(hit.x).toBeCloseTo(160 + x * 50 / den);
    expect(hit.minorRadius).toBeCloseTo(85 / Math.sqrt(den));
    const d = String(fragments.find(f => f.key === "atom-0")?.attrs.d);
    const xs = d.slice(1).split("C").map(segment => Number(segment.split(" ").at(-2)));
    expect(Math.min(...xs)).toBeCloseTo(hit.x - hit.radius);
    expect(Math.max(...xs)).toBeCloseTo(hit.x + hit.radius);
  }
});

it("clips a neighbour only once for coincident atoms and drops the hidden hits", () => {
  const c = atom("c", "C", 0, 0, 0), o = atom("o", "O", 1.4, 0, 0);
  const settings = { style: "space-filling", perspective: 0 } as const;
  const single = layoutModel3D({ ...input, settings, atoms: [c, o] });
  const repeated = layoutModel3D({ ...input, settings, atoms: [atom("a", "C", 0, 0, 0), c, o] });
  expect(repeated.atoms).toEqual(single.atoms);
  expect(repeated.fragments.find(f => f.key === "atom-2")?.attrs.d)
    .toEqual(single.fragments.find(f => f.key === "atom-1")?.attrs.d);
});

it("finishes a growing hydrogen and its seam before the final frame", () => {
  const atoms = [atom("c", "C", 0, 0, 0), { ...atom("h", "H", 0.56, 0, 0.94), parentAtomId: "c" }];
  const frame = (morph: number) => layoutModel3D({ ...input, atoms, morph, settings: { style: "space-filling" } });
  const before = frame(0.95);
  expect(before.fragments.find(f => f.key === "atom-1")?.attrs.opacity).toBeUndefined();
  expect(before.fragments.find(f => f.key === "atom-1-rim")?.attrs.d)
    .toEqual(frame(1).fragments.find(f => f.key === "atom-1-rim")!.attrs.d);
});

it("keeps the parent rim steady as its hydrogen first emerges", () => {
  const atoms = [atom("c", "C", 0, 0, 0), { ...atom("h", "H", 0.56, 0, 0.94), parentAtomId: "c" }];
  const emergence = 0.9 - 0.4 * Math.cbrt(2 * (1 - 0.6 / Math.hypot(0.56, 0.94)));
  function frame(morph: number) {
    const layout = layoutModel3D({ ...input, atoms, morph, settings: { style: "space-filling" } });
    return new Resvg(modelSvg(layout), { font: { loadSystemFonts: false } }).render().pixels;
  }
  const a = frame(emergence - 1e-7), b = frame(emergence + 1e-7);
  expect(a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0)).toBeLessThan(1020);
});

it("keeps methane opaque as the front hydrogen emerges", () => {
  const atoms = [atom("c", "C", 0, 0, 0), { ...atom("h", "H", 0, 0, 1.09), parentAtomId: "c" }];
  for (let i = 0; i < 3; i++) {
    const a = i * 2 * Math.PI / 3, r = 1.09 * Math.sqrt(8) / 3;
    atoms.push({ ...atom("h" + i, "H", r * Math.cos(a), r * Math.sin(a), -1.09 / 3), parentAtomId: "c" });
  }
  for (const look of ["flat", "glossy"] as const) {
    for (const morph of [0.512, 0.514, 0.516, 0.518, 0.52, 0.522, 0.524, 0.6, 0.75, 0.8, 0.9]) {
      const layout = layoutModel3D({ ...input, atoms, morph, settings: { style: "space-filling", look } });
      expect(layout.fragments.every(f => f.attrs.opacity === undefined)).toBe(true);
      layout.bounds = { x: 64, y: 64, width: 192, height: 192 };
      // Resolve the overlapping strokes at shared edges before checking every interior pixel.
      const { pixels } = new Resvg(modelSvg(layout), {
        font: { loadSystemFonts: false }, fitTo: { mode: "zoom", value: 3 }
      }).render();
      let alpha = 255;
      for (let y = 0; y < 600; y++) for (let x = 0; x < 600; x++) {
        if ((x - 300) ** 2 + (y - 300) ** 2 < 240 ** 2) alpha = Math.min(alpha, pixels[(600 * y + x) * 4 + 3]);
      }
      expect(alpha, look + " at " + morph).toBe(255);
    }
  }
});
