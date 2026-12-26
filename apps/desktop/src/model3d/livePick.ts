// Which atom a press takes, by Spin 3D's own rule and function (`spinOverlayAtomAt`, `spinGrabMinRadius`), applied
// to the atoms as the live view draws them; and the one picture-only fix for hydrogens a pull presses together.
import type { ProjectedModel3DAtom } from "@chemdraft/layout-engine/model3d";
import { spinGrabMinRadius, spinOverlayAtomAt } from "../interaction/spinOverlayPick";
import type { LiveTopology } from "./liveFrame";
import type { LivePoint } from "./liveGeometry";

export interface LivePickPointer extends LivePoint {
  /** "mouse", "pen" or "touch": a finger gets the larger grab area. */
  pointerType: string;
}

/**
 * The record atom a press at `pointer` takes, or undefined. The live view draws in perspective, so Spin 3D's pick is
 * handed the atoms where they are drawn (page units, the depth turned to page units too) with no turn of its own:
 * the same nearest-within-half-a-median-bond rule, at least `spinGrabMinRadius` screen pixels, nearest the viewer on
 * a tie. Only drawn atoms can be taken; `chemicalBondPairs` are the drawing's, in its atom order.
 */
export function liveAtomAt(
  atoms: readonly ProjectedModel3DAtom[], pointer: LivePickPointer, pxPerUnit: number, unitsPerAngstrom: number,
  chemicalBondPairs: readonly (readonly [number, number])[]
): number | undefined {
  if (!atoms.length) return undefined;
  const slot = new Map<number, number>();
  const coords = new Float64Array(atoms.length * 3);
  let meanX = 0, meanY = 0;
  atoms.forEach((atom, index) => {
    slot.set(Number(atom.id), index);
    coords[3 * index] = atom.x;
    coords[3 * index + 1] = -atom.y;
    coords[3 * index + 2] = atom.depth * unitsPerAngstrom;
    meanX += atom.x / atoms.length;
    meanY -= atom.y / atoms.length;
  });
  const bondPairs = chemicalBondPairs.flatMap(([a, b]) => {
    const from = slot.get(a), to = slot.get(b);
    return from === undefined || to === undefined ? [] : [[from, to] as const];
  });
  // Page y down is the pick's y up; a centre at the atoms' mean puts each one back where it is drawn.
  const found = spinOverlayAtomAt({
    quat: { w: 1, x: 0, y: 0, z: 0 }, placement: { centerX: meanX, centerY: -meanY, scale: 1 }, coords3d: coords, bondPairs
  }, pointer.x, pointer.y, coords, spinGrabMinRadius(pointer.pointerType, pxPerUnit));
  return found === undefined ? undefined : Number(atoms[found]!.id);
}

/** Two hydrogens of one atom closer than this (Å) are pressed together (docs/benchmarks/atom-pull.md). */
export const PRESSED_HYDROGENS_ANGSTROM = 0.7;

/**
 * The engine's drag can press two hydrogens of one atom together for some frames; every settle parts them. While a
 * pull runs, the picture keeps such an atom's hydrogens where they last stood apart, relative to the atom, so they
 * travel and turn with it. Only for drawing: records and the engine always get the engine's own positions.
 */
export class PressedHydrogens {
  /** Per parent record atom: its hydrogens' offsets from it, the last time none were pressed. */
  private apart = new Map<number, Float64Array>();
  private groups?: { topology: LiveTopology; byParent: Map<number, number[]> };

  /** `coords` in record order; returns them, or a copy with pressed hydrogens held apart when `pulling`. */
  show(topology: LiveTopology, coords: Float64Array, pulling: boolean): Float64Array {
    if (this.groups?.topology !== topology) {
      const byParent = new Map<number, number[]>();
      topology.atoms.forEach((atom, index) => {
        if (atom.parent !== undefined && atom.element === "H") byParent.set(atom.parent, [...byParent.get(atom.parent) ?? [], index]);
      });
      for (const [parent, list] of byParent) if (list.length < 2) byParent.delete(parent);
      this.groups = { topology, byParent };
      this.apart.clear();
    }
    let out = coords;
    for (const [parent, list] of this.groups.byParent) {
      if (!pressed(coords, list)) {
        const offsets = this.apart.get(parent) ?? new Float64Array(list.length * 3);
        list.forEach((h, k) => {
          for (let axis = 0; axis < 3; axis += 1) offsets[3 * k + axis] = coords[3 * h + axis]! - coords[3 * parent + axis]!;
        });
        this.apart.set(parent, offsets);
        continue;
      }
      const offsets = this.apart.get(parent);
      if (!pulling || !offsets) continue;
      if (out === coords) out = coords.slice();
      list.forEach((h, k) => {
        for (let axis = 0; axis < 3; axis += 1) out[3 * h + axis] = coords[3 * parent + axis]! + offsets[3 * k + axis]!;
      });
    }
    return out;
  }
}

function pressed(coords: Float64Array, list: readonly number[]): boolean {
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = 3 * list[i]!, b = 3 * list[j]!;
      if (Math.hypot(coords[a]! - coords[b]!, coords[a + 1]! - coords[b + 1]!, coords[a + 2]! - coords[b + 2]!) < PRESSED_HYDROGENS_ANGSTROM) {
        return true;
      }
    }
  }
  return false;
}
