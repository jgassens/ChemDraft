// Which drawn bond a press on the model takes: its middle part, in screen pixels at any zoom, the nearer of two, never
// one covered by another atom's ball in front of it, never one pointing at the viewer, never a bond to an added hydrogen.
import type { Model3dAtom } from "@chemdraft/chem-core";
import type { ProjectedModel3DAtom } from "@chemdraft/layout-engine/model3d";
import { describe, expect, it } from "vitest";
import { bondAt, type PickBond } from "./editPick";

/** A drawn atom: record index `index`, at x, y (page units), radius 3, at `depth` Å, 20 page units to the ångström. */
const ball = (index: number, x: number, y: number, depth = 0, extra: Partial<ProjectedModel3DAtom> = {}): ProjectedModel3DAtom =>
  ({ id: String(index), x, y, depth, scale: 20, radius: 3, ...extra });
const drawn = (...ids: string[]): Model3dAtom[] => ids.map(id => ({ id, element: "C" }));
const bond = (id: string, fromAtomId: string, toAtomId: string): PickBond => ({ id, fromAtomId, toAtomId });

/** a at (0, 0), b at (30, 0): a bond 30 units long, drawn flat. */
const flat = { atoms: [ball(0, 0, 0), ball(1, 30, 0)] };
const ab = [bond("ab", "a", "b")];

describe("pointing at a bond of the model", () => {
  it("takes the middle part, from 30 to 70 percent of the way, within 8 screen pixels of the line", () => {
    const at = (x: number, y: number) => bondAt(flat, drawn("a", "b"), ab, { x, y }, 1);
    expect(at(15, 0)).toBe("ab");
    expect(at(15, 7.9)).toBe("ab");
    expect(at(15, -7.9)).toBe("ab");
    expect(at(15, 8.1)).toBeUndefined();
    expect(at(9.1, 2)).toBe("ab");
    expect(at(20.9, -2)).toBe("ab");
  });

  it("leaves the ends to their atoms", () => {
    const at = (x: number) => bondAt(flat, drawn("a", "b"), ab, { x, y: 0 }, 1);
    expect(at(8.9)).toBeUndefined();
    expect(at(21.1)).toBeUndefined();
    expect(at(0)).toBeUndefined();
    expect(at(-5)).toBeUndefined();
    expect(at(35)).toBeUndefined();
  });

  it("can't take a bond that points at the viewer: its middle part shorter than 6 screen pixels", () => {
    // 14 units drawn: a middle part of 5.6 pixels. 16 units: 6.4.
    const short = { atoms: [ball(0, 0, 0, -0.5), ball(1, 14, 0, 0.5)] };
    expect(bondAt(short, drawn("a", "b"), ab, { x: 7, y: 0 }, 1)).toBeUndefined();
    const longer = { atoms: [ball(0, 0, 0, -0.5), ball(1, 16, 0, 0.5)] };
    expect(bondAt(longer, drawn("a", "b"), ab, { x: 8, y: 0 }, 1)).toBe("ab");
    // 15 units: a middle part of just 6, though the multiplication comes out a hair under.
    const just = { atoms: [ball(0, 0, 0), ball(1, 15, 0)] };
    expect(bondAt(just, drawn("a", "b"), ab, { x: 7.5, y: 0 }, 1)).toBe("ab");
  });

  it("measures in screen pixels at any zoom", () => {
    // Zoomed in twice: 5 page units off the line are 10 screen pixels, and the short bond's middle is 11.2 pixels.
    expect(bondAt(flat, drawn("a", "b"), ab, { x: 15, y: 5 }, 1)).toBe("ab");
    expect(bondAt(flat, drawn("a", "b"), ab, { x: 15, y: 5 }, 2)).toBeUndefined();
    expect(bondAt(flat, drawn("a", "b"), ab, { x: 15, y: 3.9 }, 2)).toBe("ab");
    const short = { atoms: [ball(0, 0, 0), ball(1, 14, 0)] };
    expect(bondAt(short, drawn("a", "b"), ab, { x: 7, y: 0 }, 1)).toBeUndefined();
    expect(bondAt(short, drawn("a", "b"), ab, { x: 7, y: 0 }, 2)).toBe("ab");
    // Zoomed out: 30 units are 12 pixels, a middle part of 4.8.
    expect(bondAt(flat, drawn("a", "b"), ab, { x: 15, y: 0 }, 0.4)).toBeUndefined();
  });

  it("of two crossing bonds takes the one nearer the viewer where they cross", () => {
    const atoms = (front: number) => ({ atoms: [ball(0, 0, 0, 0), ball(1, 30, 0, 0), ball(2, 15, -15, front), ball(3, 15, 15, front)] });
    const bonds = [bond("ab", "a", "b"), bond("cd", "c", "d")];
    expect(bondAt(atoms(1), drawn("a", "b", "c", "d"), bonds, { x: 15, y: 0 }, 1)).toBe("cd");
    expect(bondAt(atoms(-1), drawn("a", "b", "c", "d"), bonds, { x: 15, y: 0 }, 1)).toBe("ab");
    // Sloping in depth: the depth along each bond at the crossing decides, not the bonds' middles.
    const sloped = { atoms: [ball(0, 0, 0, -2), ball(1, 30, 0, 2), ball(2, 15, -15, 0.5), ball(3, 15, 15, 0.5)] };
    expect(bondAt(sloped, drawn("a", "b", "c", "d"), bonds, { x: 20, y: 0 }, 1)).toBe("ab");
    expect(bondAt(sloped, drawn("a", "b", "c", "d"), bonds, { x: 10, y: 0 }, 1)).toBe("cd");
  });

  it("gives way to another atom whose ball covers the pointer in front of the bond, never to its own ends", () => {
    const atoms = drawn("a", "b", "c");
    // c's ball at the bond's middle, half an ångström in front: c is what is seen there.
    expect(bondAt({ atoms: [...flat.atoms, ball(2, 15, 0, 0.5, { radius: 5 })] }, atoms, ab, { x: 15, y: 0 }, 1)).toBeUndefined();
    // Behind the bond, its front surface too (5 units are 0.25 Å): the bond.
    expect(bondAt({ atoms: [...flat.atoms, ball(2, 15, 0, -0.5, { radius: 5 })] }, atoms, ab, { x: 15, y: 0 }, 1)).toBe("ab");
    // Its middle a little behind, its surface in front where it covers the pointer.
    expect(bondAt({ atoms: [...flat.atoms, ball(2, 15, 0, -0.1, { radius: 5 })] }, atoms, ab, { x: 15, y: 0 }, 1)).toBeUndefined();
    // In front but not under the pointer.
    expect(bondAt({ atoms: [...flat.atoms, ball(2, 15, 10, 1, { radius: 5 })] }, atoms, ab, { x: 15, y: 0 }, 1)).toBe("ab");
    // The ends' own balls, as large as space-filling draws them, never hide their bond.
    const big = { atoms: [ball(0, 0, 0, 1, { radius: 20 }), ball(1, 30, 0, 1, { radius: 20 })] };
    expect(bondAt(big, drawn("a", "b"), ab, { x: 15, y: 0 }, 1)).toBe("ab");
    // An added hydrogen's ball in front hides it too.
    const withHydrogen: Model3dAtom[] = [...drawn("a", "b"), { element: "H", parent: 0 }];
    expect(bondAt({ atoms: [...flat.atoms, ball(2, 14, 1, 1)] }, withHydrogen, ab, { x: 15, y: 0 }, 1)).toBeUndefined();
  });

  it("reads a space-filling ball as the ellipse drawn", () => {
    const atoms = drawn("a", "b", "c");
    // Long across the bond, narrow along it: covers (15, 6), not (19, 0).
    const ellipse = ball(2, 15, 0, 1, { radius: 8, minorRadius: 2, angle: Math.PI / 2 });
    expect(bondAt({ atoms: [...flat.atoms, ellipse] }, atoms, ab, { x: 15, y: 6 }, 1)).toBeUndefined();
    expect(bondAt({ atoms: [...flat.atoms, ellipse] }, atoms, ab, { x: 19, y: 0 }, 1)).toBe("ab");
  });

  it("takes dative and hydrogen bonds too, so that the refusal can say why", () => {
    for (const order of ["dative", "hydrogen"]) {
      const bonds = [{ ...ab[0]!, order }];
      expect(bondAt(flat, drawn("a", "b"), bonds, { x: 15, y: 0 }, 1)).toBe("ab");
    }
  });

  it("never takes a bond to an added hydrogen: only the drawing's bonds count", () => {
    const atoms: Model3dAtom[] = [...drawn("a", "b"), { element: "H", parent: 0 }];
    const layout = { atoms: [...flat.atoms, ball(2, 0, 30)] };
    expect(bondAt(layout, atoms, ab, { x: 0, y: 15 }, 1)).toBeUndefined();
  });

  it("reads an edit's own picture with the bonds of the molecule it shows, by atom id in its own record", () => {
    // The picture after a new carbon n on b: n's record atom comes after b's, and the hydrogens after the drawn atoms.
    const atoms: Model3dAtom[] = [...drawn("a", "b", "n"), { element: "H", parent: 0 }];
    const layout = { atoms: [ball(0, 0, 0), ball(1, 30, 0), ball(2, 30, 30), ball(3, -10, 10)] };
    const shown = [...ab, bond("bn", "b", "n")];
    expect(bondAt(layout, atoms, shown, { x: 30, y: 15 }, 1)).toBe("bn");
    // The molecule before the edit has no such bond: nothing there.
    expect(bondAt(layout, atoms, ab, { x: 30, y: 15 }, 1)).toBeUndefined();
    // A bond whose atom the frame does not draw is skipped.
    expect(bondAt({ atoms: layout.atoms.slice(0, 2) }, atoms, shown, { x: 30, y: 15 }, 1)).toBeUndefined();
    expect(bondAt({ atoms: layout.atoms.slice(0, 2) }, atoms, shown, { x: 15, y: 0 }, 1)).toBe("ab");
  });
});
