/**
 * Which drawn bond a press on the model takes, read in the frame on the screen. Without this the middle of a bond would
 * belong to the nearer atom (the smallest reach around an atom is 14 screen pixels, the middle of a 24-pixel bond
 * 12 from both ends), and the Bond tool would add a carbon where a higher order was meant.
 */
import type { Model3dAtom } from "@chemdraft/chem-core";
import { depthAlongBond, type Model3DLayout, type ProjectedModel3DAtom } from "@chemdraft/layout-engine/model3d";
import { BOND_HIT_SCREEN_PX } from "../../interaction/hitTest";
import type { LivePoint } from "../liveGeometry";

/** The middle part of a bond, as parts of the way between its two ends as drawn. */
export const BOND_MIDDLE_FROM = 0.3;
export const BOND_MIDDLE_TO = 0.7;
/** Screen pixels: a bond whose middle part is drawn shorter than this points at the viewer and can't be hit. */
export const BOND_MIDDLE_LEAST_PX = 6;

export interface PickBond { id: string; fromAtomId: string; toAtomId: string }

/**
 * The bond whose middle part is under `pointer`, or undefined. `atoms` are the record atoms the frame `layout` was
 * drawn from (a layout atom's id is its index there); `bonds` are the drawing's, of the molecule that frame shows, so
 * a bond to an added hydrogen is never one. Of two bonds the one nearer the viewer at that point; and none where
 * another atom's drawn ball covers the pointer in front of it, since that atom is what the user sees there.
 */
export function bondAt(layout: Pick<Model3DLayout, "atoms">, atoms: readonly Model3dAtom[], bonds: readonly PickBond[],
  pointer: LivePoint, pxPerUnit: number): string | undefined {
  const indexOf = new Map<string, number>();
  atoms.forEach((atom, index) => { if (atom.id !== undefined) indexOf.set(atom.id, index); });
  const drawn = new Map(layout.atoms.map(atom => [Number(atom.id), atom]));
  const reach = BOND_HIT_SCREEN_PX / pxPerUnit;
  let best: { id: string; depth: number; ends: [ProjectedModel3DAtom, ProjectedModel3DAtom] } | undefined;
  for (const bond of bonds) {
    const [a, b] = [bond.fromAtomId, bond.toAtomId].map(id => drawn.get(indexOf.get(id) ?? -1));
    if (!a || !b) continue;
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const length = Math.hypot(dx, dy);
    // With room for rounding: (0.7 - 0.3) * 15 comes out a hair under 6.
    if ((BOND_MIDDLE_TO - BOND_MIDDLE_FROM) * length * pxPerUnit < BOND_MIDDLE_LEAST_PX - 1e-9) continue;
    const t = ((pointer.x - a.x) * dx + (pointer.y - a.y) * dy) / (length * length);
    if (t < BOND_MIDDLE_FROM || t > BOND_MIDDLE_TO) continue;
    if (Math.abs((pointer.x - a.x) * dy - (pointer.y - a.y) * dx) / length > reach) continue;
    // Larger depth is nearer the viewer, as the page paints it. With perspective, not straight along the screen line.
    const depth = depthAlongBond({ depth: a.depth, scale: a.scale || 1 }, { depth: b.depth, scale: b.scale || 1 }, t);
    if (!best || depth > best.depth) best = { id: bond.id, depth, ends: [a, b] };
  }
  if (!best) return undefined;
  const { depth, ends } = best;
  return layout.atoms.some(atom => !ends.includes(atom) && frontAt(atom, pointer) > depth) ? undefined : best.id;
}

/**
 * The depth of `atom`'s drawn ball where it covers `point` (its front surface), or -Infinity where it does not. The bond pick and
 * the drop on an atom (`snap`) both say what the eye sees there with it.
 */
export function frontAt(atom: ProjectedModel3DAtom, point: LivePoint): number {
  const [dx, dy] = [point.x - atom.x, point.y - atom.y];
  let k: number;
  if (atom.minorRadius === undefined) {
    k = (dx * dx + dy * dy) / (atom.radius * atom.radius);
  } else {
    // Space-filling draws an ellipse: its axes in the page, turned by `angle`.
    const [c, s] = [Math.cos(atom.angle ?? 0), Math.sin(atom.angle ?? 0)];
    const [u, v] = [(dx * c + dy * s) / atom.radius, (dy * c - dx * s) / atom.minorRadius];
    k = u * u + v * v;
  }
  if (!(k <= 1)) return -Infinity;
  // The radius in ångström at the ball's own depth; the surface stands out from the middle toward the viewer.
  return atom.depth + (atom.radius / (atom.scale || 1)) * Math.sqrt(1 - k);
}
