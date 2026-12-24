import { Resvg } from "@resvg/resvg-js";
import { expect, it } from "vitest";
import { layoutModel3D, type Model3DInput } from "../index";
import { fixture } from "./fixtures";
import { scene } from "./rays";
import { modelSvg } from "./svg";

const corners = Array.from({ length: 8 }, (_, i) => {
  const point = (r: number) => ({ x: i & 1 ? r : -r, y: i & 2 ? r : -r, z: i & 4 ? r : -r });
  return [{ id: "c" + i, element: "C", position: point(0.78) },
    { id: "h" + i, element: "H", position: point(1.41), parentAtomId: "c" + i }];
});
const examples = {
  ethanol: fixture("ethanol"), caffeine: fixture("caffeine"), ibuprofen: fixture("ibuprofen"),
  cubane: { ...fixture("ethanol"), atoms: corners.flat(), bonds: [] }
};

function check(input: Model3DInput) {
  const { front, spheres, camera } = scene(input);
  const layout = layoutModel3D(input);
  const size = 112, span = Math.ceil(camera.reach * camera.units * 1.14);
  const { x, y } = camera.origin;
  layout.bounds = { x: x - span + 4, y: y - span + 4, width: span * 2 - 8, height: span * 2 - 8 };
  // Keep path geometry and paint order. Assign a distinct RGB to each input sphere.
  const colors = spheres.map((_, i) => (i + 1) * 0x9e3779 & 0xffffff);
  for (const shape of layout.fragments) {
    const match = /^atom-(\d+)$/.exec(shape.key);
    if (!match) continue;
    const color = colors[Number(match[1])];
    shape.attrs.fill = shape.attrs.stroke = "#" + color.toString(16).padStart(6, "0");
  }
  const { pixels } = new Resvg(modelSvg(layout), {
    font: { loadSystemFonts: false }, fitTo: { mode: "width", value: size }
  }).render();
  const unit = 2 * span / (size * camera.units);
  // Resolve narrow caps at subpixel intervals within a pixel of a mismatch.
  function nearEdge(u: number, v: number, hit: number) {
    for (let dy = -1; dy <= 1; dy += 0.25) for (let dx = -1; dx <= 1; dx += 0.25) {
      if (front(u + dx * unit, v + dy * unit) !== hit) return true;
    }
    return false;
  }
  let checked = 0;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const u = (i + 0.5 - size / 2) * unit, v = (size / 2 - j - 0.5) * unit;
    const p = j * size + i, hit = front(u, v);
    const color = colors[hit] ?? 0;
    const error = Math.max(Math.abs(pixels[4 * p] - (color >> 16)),
      Math.abs(pixels[4 * p + 1] - ((color >> 8) & 255)), Math.abs(pixels[4 * p + 2] - (color & 255)));
    if (error > 6 || Math.abs(pixels[4 * p + 3] - (hit < 0 ? 0 : 255)) > 1) {
      if (nearEdge(u, v, hit)) continue;
      throw new Error(`Pixel (${i},${j}) expected atom ${spheres[hit]?.id ?? "background"} at morph ${input.morph}, `
        + `perspective ${input.settings?.perspective}, rotation ${JSON.stringify(input.view.rotation)}`);
    }
    if (hit >= 0) checked++;
  }
  expect(checked).toBeGreaterThan(300);
}

for (const [name, input] of Object.entries(examples)) {
  it("matches ray-traced space-filling surfaces of " + name, () => {
    for (const rotation of [input.view.rotation, { w: 1, x: 0.7, y: -0.4, z: 0.2 }, { w: 0.2, x: 0.3, y: 1, z: -0.6 }]) {
      for (const perspective of [0, 0.2, 1]) for (const morph of [0, 0.51, 0.517, 0.62, 1]) {
        check({ ...input, morph, view: { ...input.view, rotation },
          settings: { style: "space-filling", look: "glossy", perspective } });
      }
    }
  });
}
