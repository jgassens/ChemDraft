import { expect, it } from "vitest";
import { occluders, spatialSearch } from "../occlusion";
import { createModel3DProjection } from "../projection";
import { fixture } from "./fixtures";

it("limits a rail search to nearby cells and the relevant depth interval", () => {
  const input = fixture("large", { perspective: 0 });
  const camera = createModel3DProjection(input);
  let reads = 0;
  const balls = Array.from({ length: 999 }, (_, i) => {
    const atom = input.atoms[0];
    const point = { x: i % 3 === 0 ? 1 : 100, y: 1, z: i - 498 };
    const page = { ...camera.projectView(point), radius: 10, id: String(i) };
    return { atom, point, color: 0, opacity: 1, get page() { reads++; return page; } };
  });
  const candidates = occluders(balls, camera);
  const a = camera.projectView({ x: 0, y: 1, z: -1 });
  const b = camera.projectView({ x: 2, y: 1, z: 1 });
  reads = 0;
  expect(candidates(a, b, 4).map(ball => ball.page.id)).toEqual(["498"]);
  expect(reads).toBeLessThan(30);
  const dash = candidates(a, b, 4, 0.05);
  expect(dash[0]).toBe(balls[498]);
  expect(dash.at(-1)).toBe(balls[996]);
});

it("limits a sphere search to neighbours in all three dimensions", () => {
  let reads = 0;
  const spheres = Array.from({ length: 1000 }, (_, i) => {
    const page = { x: i % 2 ? 0 : 50, y: 0, depth: i - 501, radius: 1.7, scale: 1 };
    return { get page() { reads++; return page; } };
  });
  const search = spatialSearch(spheres, 1.7, { x: 0, y: 0 });
  const p = spheres[501].page;
  reads = 0;
  expect(search(p, p, p.radius, p.radius, true).map(s => s.page.depth)).toEqual([-2, 0, 2]);
  expect(reads).toBeLessThan(30);
});
