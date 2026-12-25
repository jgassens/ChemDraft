import { expect, it } from "vitest";
import { createModel3DProjection, layoutModel3D, model3DFrame } from "../index";

const atoms = [{ id: "a", element: "C", position: { x: -2, y: -3, z: 3 } },
  { id: "b", element: "O", position: { x: 4, y: 7, z: -5 } }];
const view = { center: { x: 100, y: 40 }, unitsPerAngstrom: 15, dark: false, paper: "#fff",
  rotation: { w: 1, x: 0, y: 0, z: 0 } };

it.each([0, 0.2, 1])("inverts rotated page coordinates at perspective %s", perspective => {
  for (const rotation of [view.rotation, { w: 0.1, x: 1, y: 0.5, z: -0.4 }]) {
    const camera = createModel3DProjection({ atoms, view: { ...view, rotation }, settings: { perspective } });
    expect(camera.project({ x: 1, y: 2, z: -1 })).toMatchObject(view.center);
    for (const { position } of atoms) {
      const page = camera.project(position);
      expect(page.scale).toBeLessThan(30);
      const p = camera.unproject(page, page.depth);
      for (const axis of ["x", "y", "z"] as const) expect(p[axis]).toBeCloseTo(position[axis], 10);
    }
  }
});

it("projects positive y upward and positive depth closer", () => {
  const { project } = createModel3DProjection({ atoms, view });
  expect(project(atoms[1].position).y).toBeLessThan(40);
  expect(project(atoms[0].position).scale).toBeGreaterThan(project(atoms[1].position).scale);
});

it("keeps unattached atoms and their ink fixed while dragging with perspective", () => {
  const original = [...atoms, { id: "c", element: "N", position: { x: 0, y: 2, z: 1 } }];
  const input = { atoms: original, bonds: [], idPrefix: "drag", settings: { perspective: 1 },
    view: { ...view, ...model3DFrame(original), rotation: { w: 1, x: 0.2, y: 0.4, z: 0.3 } } };
  const camera = createModel3DProjection(input);
  const before = layoutModel3D(input);
  const start = camera.project(original[0].position);
  const target = { x: start.x + 800, y: start.y - 450 };
  const position = camera.unproject(target, start.depth);
  const moved = { ...input, atoms: [{ ...original[0], position }, ...original.slice(1)] };
  const after = layoutModel3D(moved);
  expect(createModel3DProjection(moved).reach).toEqual(input.view.reach);
  expect(after.atoms.filter(a => a.id !== "a")).toEqual(before.atoms.filter(a => a.id !== "a"));
  for (const key of ["atom-1", "atom-2"]) {
    expect(after.fragments.find(f => f.key === key)).toEqual(before.fragments.find(f => f.key === key));
  }
  const hit = after.atoms.find(a => a.id === "a")!;
  expect(hit.x).toBeCloseTo(target.x);
  expect(hit.y).toBeCloseTo(target.y);
  expect(after.bounds.x + after.bounds.width).toBeGreaterThanOrEqual(hit.x + hit.radius);
});

it("defaults pivot and reach independently", () => {
  const frame = model3DFrame(atoms);
  expect(frame.pivot).toEqual({ x: 1, y: 2, z: -1 });
  const pivot = { x: 2, y: 0, z: 0 };
  const camera = createModel3DProjection({ atoms, view: { ...view, pivot } });
  expect(camera.project(pivot)).toMatchObject(view.center);
  expect(camera.reach).toBeCloseTo(Math.hypot(2, 7, -5) + 1.52);
  expect(createModel3DProjection({ atoms, view: { ...view, reach: 50 } }).reach).toBe(50);
});

it("frames van der Waals surfaces across styles and clamps an unsafe fixed reach", () => {
  const salt = [{ id: "cs", element: "Cs", position: { x: 0, y: 0, z: 1.65 } },
    { id: "cl", element: "Cl", position: { x: 0, y: 0, z: -1.65 } }];
  expect(model3DFrame(salt).reach).toBeCloseTo(5.13);
  for (const style of ["stick", "wireframe", "ball-stick", "space-filling"] as const) {
    for (const reach of [undefined, 0.1, 9]) {
      const camera = createModel3DProjection({ atoms: salt, view: { ...view, reach }, settings: { perspective: 1, style } });
      expect(camera.reach).toBeCloseTo(Math.max(5.13, reach ?? 0));
      expect(camera.strength * 5.13).toBeLessThanOrEqual(0.450001);
    }
  }
});
