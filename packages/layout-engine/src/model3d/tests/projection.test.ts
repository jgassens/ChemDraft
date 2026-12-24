import { expect, it } from "vitest";
import { createModel3DProjection } from "../projection";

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
