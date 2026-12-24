// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { LayoutPoint } from "../index";
import { cleanModel3DSettings } from "./settings";
import type { Model3DInput, Model3DPoint, ProjectedModel3DPoint } from "./types";

export function validPoint({ x, y, z }: Model3DPoint): boolean {
  return Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) <= 1e6;
}

export function difference(a: Model3DPoint, b: Model3DPoint): Model3DPoint {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function offset(a: Model3DPoint, b: Model3DPoint, t: number): Model3DPoint {
  return { x: a.x + t * b.x, y: a.y + t * b.y, z: a.z + t * b.z };
}

export function length(p: Model3DPoint): number {
  return Math.hypot(p.x, p.y, p.z);
}

const finite = (n: number) => Math.abs(n) <= 1e12 ? n : 0;

export function model3DFrame(atoms: Model3DInput["atoms"]) {
  return frame(atoms);
}

function frame(atoms: Model3DInput["atoms"], pivot?: Model3DPoint, fixedReach?: number) {
  const fixed = pivot && validPoint(pivot);
  const distance = finite(fixedReach ?? 0);
  if (fixed && distance >= 1e-6) return { pivot: { ...pivot }, reach: distance };
  const points = atoms.map(atom => atom.position).filter(validPoint);
  const center = fixed ? { ...pivot } : { x: 0, y: 0, z: 0 };
  if (!fixed) {
    for (const p of points) {
      center.x += p.x / points.length;
      center.y += p.y / points.length;
      center.z += p.z / points.length;
    }
  }
  if (distance >= 1e-6) return { pivot: center, reach: distance };
  let reach = 1;
  for (const p of points) reach = Math.max(reach, length(difference(p, center)) + 0.65);
  return { pivot: center, reach };
}

export function createModel3DProjection({ atoms, view, settings }: Pick<Model3DInput, "atoms" | "view" | "settings">) {
  const { pivot: center, reach } = frame(atoms, view.pivot, view.reach);
  const { w, x, y, z } = view.rotation;
  const norm = Math.hypot(w, x, y, z);
  function rotate(p: Model3DPoint, inverse = false): Model3DPoint {
    if (!Number.isFinite(norm) || !norm) return p;
    const a = x / norm, b = y / norm, c = z / norm, d = (inverse ? -w : w) / norm;
    const u = 2 * (b * p.z - c * p.y), v = 2 * (c * p.x - a * p.z), t = 2 * (a * p.y - b * p.x);
    return { x: p.x + d * u + b * t - c * v, y: p.y + d * v + c * u - a * t, z: p.z + d * t + a * v - b * u };
  }

  // A rotation-invariant camera distance keeps near-side magnification below 2x.
  const strength = 0.45 * cleanModel3DSettings(settings).perspective / reach;
  const units = finite(view.unitsPerAngstrom) >= 1e-6 ? view.unitsPerAngstrom : 1;
  const origin = { x: finite(view.center.x), y: finite(view.center.y) };
  const scaleAt = (depth: number) => units / Math.max(0.5, 1 - depth * strength);
  const toView = (p: Model3DPoint) => rotate(validPoint(p) ? difference(p, center) : { x: 0, y: 0, z: 0 });
  function projectView(p: Model3DPoint): ProjectedModel3DPoint {
    const scale = scaleAt(p.z);
    return { x: origin.x + p.x * scale, y: origin.y - p.y * scale, depth: p.z, scale };
  }
  function unproject(page: LayoutPoint, depth: number): Model3DPoint {
    const z = finite(depth), scale = scaleAt(z);
    const x = Number.isFinite(page.x) ? (page.x - origin.x) / scale : 0;
    const y = Number.isFinite(page.y) ? (origin.y - page.y) / scale : 0;
    return offset(center, rotate({ x, y, z }, true), 1);
  }
  return { project: (p: Model3DPoint) => projectView(toView(p)), unproject, toView, projectView, reach, origin, units, strength };
}

export type Model3DProjection = ReturnType<typeof createModel3DProjection>;
