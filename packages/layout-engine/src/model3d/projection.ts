// Adapted from ReShiki models3d.rs (6597dd4), MIT. See NOTICE.
import type { LayoutPoint } from "../index";
import { element } from "./elements";
import { cleanModel3DSettings } from "./settings";
import type { Model3DAtom, Model3DInput, Model3DPoint, ProjectedModel3DPoint } from "./types";

export function validPoint(p: Model3DPoint): boolean {
  return Number.isFinite(p?.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
    && Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1e6;
}

export function validAtoms(atoms: Model3DInput["atoms"]) {
  const unique = new Map<string, Model3DAtom>();
  if (!Array.isArray(atoms)) return unique;
  for (const atom of atoms) {
    if (typeof atom?.id !== "string" || !validPoint(atom.position) || unique.has(atom.id)) continue;
    const symbol = atom.element;
    unique.set(atom.id, typeof symbol === "string" && /^[A-Z][a-z]?$/.test(symbol) ? atom : { ...atom, element: "" });
  }
  return unique;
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

const finite = (n: number) => Number.isFinite(n) && Math.abs(n) <= 1e12 ? n : 0;

export function model3DFrame(atoms: Model3DInput["atoms"]) {
  return frame([...validAtoms(atoms).values()]);
}

function frame(atoms: Model3DInput["atoms"], pivot?: Model3DPoint, fixedReach?: number) {
  const fixed = pivot && validPoint(pivot);
  const distance = finite(fixedReach ?? 0);
  if (fixed && distance >= 1e-6) return { pivot: { ...pivot }, reach: distance };
  const center = fixed ? { ...pivot } : { x: 0, y: 0, z: 0 };
  if (!fixed) {
    for (const { position: p } of atoms) {
      center.x += p.x / atoms.length;
      center.y += p.y / atoms.length;
      center.z += p.z / atoms.length;
    }
  }
  if (distance >= 1e-6) return { pivot: center, reach: distance };
  let reach = 1;
  for (const atom of atoms) {
    const { radius } = element(atom.element, "space-filling", false);
    reach = Math.max(reach, length(difference(atom.position, center)) + radius);
  }
  return { pivot: center, reach };
}

type CameraInput = Pick<Model3DInput, "atoms" | "view" | "settings">;

export function createModel3DProjection(input: CameraInput) {
  return projection(input, [...validAtoms(input.atoms).values()]);
}

export function projection({ view, settings }: CameraInput, atoms: Model3DInput["atoms"]) {
  const { pivot: center, reach: requested } = frame(atoms, view?.pivot, view?.reach);
  const { w, x, y, z } = view?.rotation ?? { w: 1, x: 0, y: 0, z: 0 };
  const norm = [w, x, y, z].every(Number.isFinite) ? Math.hypot(w, x, y, z) : 0;
  function rotate(p: Model3DPoint, inverse = false): Model3DPoint {
    if (!Number.isFinite(norm) || !norm) return p;
    const a = x / norm, b = y / norm, c = z / norm, d = (inverse ? -w : w) / norm;
    const u = 2 * (b * p.z - c * p.y), v = 2 * (c * p.x - a * p.z), t = 2 * (a * p.y - b * p.x);
    return { x: p.x + d * u + b * t - c * v, y: p.y + d * v + c * u - a * t, z: p.z + d * t + a * v - b * u };
  }

  // A fixed frame permits lateral dragging, but must still contain the nearest surface.
  let reach = requested;
  if (finite(view?.reach ?? 0) >= 1e-6) {
    for (const atom of atoms) {
      const { radius } = element(atom.element, "space-filling", false);
      reach = Math.max(reach, rotate(difference(atom.position, center)).z + radius);
    }
  }
  const strength = 0.45 * cleanModel3DSettings(settings).perspective / reach;
  const units = finite(view?.unitsPerAngstrom) >= 1e-6 ? view.unitsPerAngstrom : 1;
  const origin = { x: finite(view?.center?.x), y: finite(view?.center?.y) };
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
