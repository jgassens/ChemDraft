// Spin 3D's grab rule on the atoms the live view draws, and the picture-only fix for hydrogens pressed together.
import type { Model3dAtom } from "@chemdraft/chem-core";
import type { ProjectedModel3DAtom } from "@chemdraft/layout-engine/model3d";
import { describe, expect, it } from "vitest";
import { SPIN_GRAB_MIN_CSS_PX, SPIN_GRAB_MIN_TOUCH_CSS_PX } from "../interaction/spinOverlayPick";
import type { LiveTopology } from "./liveFrame";
import { PressedHydrogens, liveAtomAt } from "./livePick";

const atom = (id: number, x: number, y: number, depth = 0): ProjectedModel3DAtom => ({ id: String(id), x, y, depth, scale: 20, radius: 4 });

describe("which atom a press takes", () => {
  // Bonds 1.5 Å at 20 units per Å: half a median bond is 15 page units.
  const atoms = [atom(0, 100, 100), atom(1, 130, 100), atom(2, 160, 100)];
  const bonds = [[0, 1], [1, 2]] as const;

  it("the nearest within half a median bond, measured where the atoms are drawn", () => {
    expect(liveAtomAt(atoms, { x: 112, y: 104, pointerType: "mouse" }, 1, 20, bonds)).toBe(0);
    expect(liveAtomAt(atoms, { x: 118, y: 100, pointerType: "mouse" }, 1, 20, bonds)).toBe(1);
    expect(liveAtomAt(atoms, { x: 100, y: 120, pointerType: "mouse" }, 1, 20, bonds)).toBeUndefined();
  });

  it("at least Spin 3D's grab area on the screen, a finger's larger, at every zoom", () => {
    // Zoomed out to a quarter: 14 screen pixels are 56 page units, so far more than half a bond away still takes it.
    expect(liveAtomAt(atoms, { x: 100, y: 100 + SPIN_GRAB_MIN_CSS_PX * 4 - 1, pointerType: "mouse" }, 0.25, 20, bonds)).toBe(0);
    expect(liveAtomAt(atoms, { x: 100, y: 100 + SPIN_GRAB_MIN_CSS_PX + 2, pointerType: "mouse" }, 1, 20, bonds)).toBeUndefined();
    expect(liveAtomAt(atoms, { x: 100, y: 100 + SPIN_GRAB_MIN_CSS_PX + 2, pointerType: "touch" }, 1, 20, bonds)).toBe(0);
    expect(liveAtomAt(atoms, { x: 100, y: 100 + SPIN_GRAB_MIN_TOUCH_CSS_PX + 2, pointerType: "touch" }, 1, 20, bonds)).toBeUndefined();
  });

  it("on a tie, the atom nearer the viewer", () => {
    const stacked = [atom(0, 100, 100, -1), atom(1, 100, 100, 1), atom(2, 130, 100)];
    expect(liveAtomAt(stacked, { x: 100, y: 100, pointerType: "pen" }, 1, 20, bonds)).toBe(1);
  });
});

describe("hydrogens a pull presses together", () => {
  const atoms: Model3dAtom[] = [{ element: "C", id: "a" }, { element: "H", parent: 0 }, { element: "H", parent: 0 }, { element: "H", parent: 0 }];
  const topology = { atoms, engineAtom: [0, 1, 2, 3], drawnCount: 1 } as unknown as LiveTopology;
  const apart = Float64Array.from([0, 0, 0, 1, 0, 0, -0.5, 0.9, 0, -0.5, -0.9, 0]);

  it("while pulling, an atom's hydrogens stay where they last stood apart, moving with the atom", () => {
    const fix = new PressedHydrogens();
    expect(fix.show(topology, apart, true)).toBe(apart);
    // The atom moved by one along z and two of its hydrogens were pressed to 0.1 Å.
    const pressed = Float64Array.from([0, 0, 1, 1, 0, 1, 1.1, 0, 1, -0.5, -0.9, 1]);
    const shown = fix.show(topology, pressed, true);
    expect(Array.from(shown)).toEqual([0, 0, 1, 1, 0, 1, -0.5, 0.9, 1, -0.5, -0.9, 1]);
    expect(Array.from(pressed)).toEqual([0, 0, 1, 1, 0, 1, 1.1, 0, 1, -0.5, -0.9, 1]);
    // Not pulling (a settle that has not parted them yet would still be shown as the engine has it).
    expect(fix.show(topology, pressed, false)).toBe(pressed);
  });
});
