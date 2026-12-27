// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { Ball } from "./balls";
import { isHydrogen, stickRadius } from "./elements";
import type { Paint } from "./paint";
import { difference, length, offset } from "./projection";
import type { Rail } from "./sticks";
import type { Model3DBond, Model3DPoint as Point } from "./types";

const zero = { x: 0, y: 0, z: 0 };
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y + a.z * b.z;
const unit = (a: Point) => offset(zero, a, 1 / length(a));

export type Neighbors = Map<Ball, { other: Ball; order: Model3DBond["order"] }[]>;

function localPlane(a: Ball, b: Ball, axis: Point, neighbors: Neighbors, aromatic: boolean) {
  let best = zero, sum = zero;
  for (const anchor of [a, b]) {
    for (const { other, order } of neighbors.get(anchor) ?? []) {
      if (other === a || other === b || isHydrogen(other.atom.element)) continue;
      const v = difference(other.point, anchor.point);
      const across = offset(v, axis, -dot(v, axis));
      if (length(across) < 0.15) continue;
      if (length(across) > length(best) + 1e-9) best = across;
      if (aromatic && order === "aromatic") sum = offset(sum, unit(across), 1);
    }
  }
  return length(sum) > 0.15 ? unit(sum) : length(best) ? unit(best) : undefined;
}

export function bondRails(paint: Paint, a: Ball, b: Ball, order: Model3DBond["order"], neighbors: Neighbors): Rail[] {
  const wire = paint.settings.style === "wireframe", stick = paint.settings.style === "stick";
  if (order === "single") return [{ shift: zero, radius: wire ? 0.024 : stick ? stickRadius : 0.085, dashed: false }];
  if (order === "hydrogen" || order === "ionic" || order === "dative") {
    return [{ shift: zero, radius: wire ? 0.02 : 0.045, dashed: true }];
  }
  const axis = difference(b.point, a.point);
  const dx = b.page.x - a.page.x, dy = b.page.y - a.page.y;
  const distance = Math.hypot(dx, dy);
  if (length(axis) < 1e-6) return [];
  const aromatic = order === "aromatic", triple = order === "triple";
  const plane = localPlane(a, b, unit(axis), neighbors, aromatic);
  const axial = plane ?? { x: 0, y: -1, z: 0 };
  const normal = distance ? { x: -dy / distance, y: -dx / distance, z: 0 } : axial;
  const gap = wire ? 0.075 : triple ? 0.125 : stick ? 0.1 : 0.095;
  const radius = wire ? 0.019 : triple ? (stick ? stickRadius - gap : 0.039) : stick ? stickRadius - gap : 0.051;
  let across = normal;
  if (plane) {
    const mid = offset(a.point, axis, 0.5);
    const q = paint.camera.projectView(mid), p = paint.camera.projectView(offset(mid, plane, 0.1));
    const separation = ((p.x - q.x) * normal.x - (p.y - q.y) * normal.y) / (0.1 * p.scale);
    // Compress the minimum spacing within four degrees of edge-on.
    const clearance = stick ? 0.035 : wire ? 0.015 : 0.019;
    const minimum = Math.min(1, (radius + clearance) * (triple ? 2 : 1) / gap);
    const t = Math.min(1, Math.abs(separation) / 0.07);
    const opened = Math.sign(separation) * Math.max(Math.abs(separation), minimum * t * (2 - t));
    across = stick ? offset(zero, normal, opened) : offset(plane, normal, opened - separation);
  }
  // The page normal is undefined end-on.
  const tilt = Math.min(1, distance / (gap * (a.page.scale + b.page.scale)));
  if (tilt < 1) across = offset(axial, difference(across, axial), tilt * tilt * (3 - 2 * tilt));
  const side = (sign: number): Rail => ({
    shift: offset(zero, across, sign * gap), radius, dashed: aromatic && sign > 0,
    outer: stick && triple ? offset(zero, length(across) ? across : normal, sign) : undefined
  });
  return triple ? [side(-1), side(0), side(1)] : [side(-1), side(1)];
}
