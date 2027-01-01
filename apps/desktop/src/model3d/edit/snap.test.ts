// The snap of a held atom onto another: which atom is meant, and that one that can't take the bond is still the one meant.
import { describe, expect, it } from "vitest";
import { snap, SNAP_ON_PX, type SnapAtom } from "./snap";

const atom = (index: number, x: number, possible: boolean, blocking = false): SnapAtom => ({ index, x, y: 0, possible, ...(blocking ? { blocking } : {}) });
const at = (x: number) => ({ x, y: 0 });

describe("snap", () => {
  it("snaps to the nearest possible atom within the snap, and to none farther", () => {
    expect(snap({}, at(3), [atom(1, 0, true), atom(2, 40, true)])).toEqual({ target: 1 });
    expect(snap({}, at(SNAP_ON_PX + 1), [atom(1, 0, true)])).toEqual({});
  });

  it("does not snap to an atom a blocking one is nearer the pointer than, though it is within the snap", () => {
    // A fluorine at 0 and a carbon 11 px away; the pointer is 2 px from the fluorine.
    const atoms = [atom(1, 0, false, true), atom(2, 11, true)];
    expect(snap({}, at(2), atoms)).toEqual({});
    // The carbon nearer the pointer still snaps.
    expect(snap({}, at(9), atoms)).toEqual({ target: 2 });
    // Without the flag the atom that can't take the bond is passed over, as before.
    expect(snap({}, at(2), [atom(1, 0, false), atom(2, 11, true)])).toEqual({ target: 2 });
  });

  it("lets go of a snapped atom once a blocking one is nearer the pointer than it", () => {
    const atoms = [atom(1, 0, false, true), atom(2, 11, true)];
    expect(snap({ target: 2 }, at(8), atoms)).toEqual({ target: 2 });
    expect(snap({ target: 2 }, at(3), atoms)).toEqual({});
  });

  it("lets go of a snapped atom once another possible atom is clearly nearer the pointer, and only then", () => {
    // Two atoms 16 px apart: each can be snapped to within 8 px, and a snapped one is held up to 12.
    const atoms = [atom(1, 0, true), atom(2, 16, true)];
    expect(snap({}, at(3), atoms)).toEqual({ target: 1 });
    // Going from the first to the second the bond is made to the second as soon as it is the nearer by 2 px (the pointer 7 px from it).
    expect(snap({ target: 1 }, at(9), atoms)).toEqual({ target: 2 });
    expect(snap({ target: 1 }, at(10), atoms)).toEqual({ target: 2 });
    // It does not flutter: nearer by less than 2 px, the snapped one stays, and so on the way back.
    expect(snap({ target: 1 }, at(8.5), atoms)).toEqual({ target: 1 });
    expect(snap({ target: 2 }, at(7.5), atoms)).toEqual({ target: 2 });
    expect(snap({ target: 2 }, at(6), atoms)).toEqual({ target: 1 });
    // An atom that could not be snapped to by itself takes nothing from the snapped one: one that can't take the bond, or one with
    // another possible atom so near that its own reach (half the way to it) does not come to the pointer.
    expect(snap({ target: 1 }, at(9), [atom(1, 0, true), atom(2, 16, false)])).toEqual({ target: 1 });
    expect(snap({ target: 1 }, at(9), [atom(1, 0, true), atom(2, 16, true), atom(3, 24, true)])).toEqual({ target: 1 });
    // A blocking atom nearer the pointer than both lets go of the snapped one, as before.
    expect(snap({ target: 1 }, at(9), [atom(1, 0, true), atom(2, 16, true, false), atom(3, 9, false, true)])).toEqual({});
  });

  it("is no matter for a blocking atom beyond the possible one, or on the pointer's far side", () => {
    expect(snap({}, at(0), [atom(1, 30, false, true), atom(2, 5, true)])).toEqual({ target: 2 });
  });
});
