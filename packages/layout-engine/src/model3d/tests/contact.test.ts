import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { layoutModel3D, type Model3DAtom, type Model3DInput } from "../index";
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
    const k = 0.45 * perspective / view.reach;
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
  const { fragments } = layoutModel3D({ ...input, atoms, settings: { style: "space-filling", atomLabels: "all" } });
  expect(fragments.map(f => f.key)).toEqual(["defs", "atom-2", "atom-2-rim", "atom-2-label"]);
});

it("handles a full contact circle and falls back at the eye", () => {
  const atoms = [atom("a", "C", 0, 0, 0), atom("b", "H", 0, 0, 1)];
  const settings = { style: "space-filling", perspective: 0 } as const;
  const { fragments } = layoutModel3D({ ...input, atoms, settings });
  expect(String(fragments.find(f => f.key === "atom-0")?.attrs.d).match(/M/g)).toHaveLength(2);
  const close = layoutModel3D({ ...input, atoms, settings: { ...settings, perspective: 1 },
    view: { ...view, reach: 0.45 } });
  expect(JSON.stringify(close)).not.toMatch(/NaN|Infinity|null/);
});
