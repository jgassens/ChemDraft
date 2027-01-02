// The snap of a held atom onto another: which atom is meant, that one in front of another is the one meant where balls lie on
// each other, that one that can't take the bond is still the one meant, and that nothing is refused.
import { describe, expect, it } from "vitest";
import { atomOver, snap, SNAP_ON_PX, type SnapAtom } from "./snap";

const atom = (index: number, x: number, possible: boolean, blocking = false, front?: number): SnapAtom =>
  ({ index, x, y: 0, possible, ...(blocking ? { blocking } : {}), ...(front === undefined ? {} : { front }) });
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
    // An atom that can't take the bond takes nothing from the snapped one.
    expect(snap({ target: 1 }, at(9), [atom(1, 0, true), atom(2, 16, false)])).toEqual({ target: 1 });
    // A blocking atom nearer the pointer than both lets go of the snapped one, as before.
    expect(snap({ target: 1 }, at(9), [atom(1, 0, true), atom(2, 16, true, false), atom(3, 9, false, true)])).toEqual({});
  });

  it("is no matter for a blocking atom beyond the possible one, or on the pointer's far side", () => {
    expect(snap({}, at(0), [atom(1, 30, false, true), atom(2, 5, true)])).toEqual({ target: 2 });
  });

  it("reaches the whole 14 px of every possible atom, never less for another atom near it", () => {
    // Two atoms 4 px apart, the pointer between them and either side of them: one is snapped to, the nearer, and nothing refuses.
    const pair = [atom(1, 0, true), atom(2, 4, true)];
    for (const [x, target] of [[-6, 1], [1, 1], [3, 2], [11, 2]] as const) expect(snap({}, at(x), pair), `at ${x}`).toEqual({ target });
    // Exactly on top of each other: the same one each time.
    expect(snap({}, at(0), [atom(1, 0, true), atom(2, 0, true)])).toEqual({ target: 1 });
    // The answer has no reason to give.
    expect(Object.keys(snap({}, at(2), pair))).toEqual(["target"]);
  });

  it("takes, of the atoms whose ball covers the pointer, the one in front, from either side, whatever is nearer the pointer", () => {
    // The zinc at index 2 is in front (depth 3) of the carbon at index 1 (depth 1); the pointer is nearer the carbon.
    const both = [atom(1, 0, true, false, 1), atom(2, 4, true, false, 3)];
    for (const x of [-2, 0, 1, 2, 3, 6]) expect(snap({}, at(x), both), `at ${x}`).toEqual({ target: 2 });
    // The other way round: the atom at index 1 is in front.
    const swapped = [atom(1, 0, true, false, 3), atom(2, 4, true, false, 1)];
    for (const x of [-2, 0, 2, 3, 6]) expect(snap({}, at(x), swapped), `at ${x}`).toEqual({ target: 1 });
    // A snapped atom behind gives way to the one in front at once, with no 2 px to wait for.
    expect(snap({ target: 1 }, at(0), both)).toEqual({ target: 2 });
    // Level balls: the nearer to the pointer.
    expect(snap({}, at(3), [atom(1, 0, true, false, 2), atom(2, 4, true, false, 2)])).toEqual({ target: 2 });
  });

  it("lets a ball that covers the pointer take it beyond 14 px, and otherwise takes the nearest within 14", () => {
    expect(snap({}, at(30), [atom(1, 0, true)])).toEqual({});
    expect(snap({}, at(30), [atom(1, 0, true, false, 1), atom(2, 40, true)])).toEqual({ target: 1 });
    // No ball covers it: the nearest within 14.
    expect(snap({}, at(9), [atom(1, 0, true), atom(2, 12, true)])).toEqual({ target: 2 });
  });

  it("never lets an atom that can't take the bond cover one that can, but a blocking one still stands in the way", () => {
    // A neighbor in front, covering the pointer: the atom behind it that can take the bond is the one.
    expect(snap({}, at(1), [atom(1, 0, false, false, 5), atom(2, 3, true, false, 1)])).toEqual({ target: 2 });
    expect(snap({}, at(1), [atom(1, 0, false, false, 5), atom(2, 3, true)])).toEqual({ target: 2 });
    // A blocking atom nearer the pointer than the atom in front does.
    expect(snap({}, at(1), [atom(1, 0, false, true), atom(2, 3, true, false, 1)])).toEqual({});
  });

  it("names the atom meant at the pointer whatever it can take: the one in front, else the nearest within 14", () => {
    expect(atomOver(at(1), [atom(1, 0, false, false, 1), atom(2, 3, false, false, 4)])?.index).toBe(2);
    expect(atomOver(at(1), [atom(1, 0, false), atom(2, 3, true)])?.index).toBe(1);
    expect(atomOver(at(SNAP_ON_PX + 1), [atom(1, 0, true)])).toBeUndefined();
  });
});
