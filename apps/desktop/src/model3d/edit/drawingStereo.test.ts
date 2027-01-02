import { expect, it } from "vitest";
import { statedEnded, type DrawingStereo } from "./drawingStereo";

const reading = (centers: string[], doubles: string[], possible?: string[]): DrawingStereo =>
  ({ check: () => undefined, centers: new Set(centers), doubles: new Set(doubles), ...(possible ? { possibleDoubles: () => new Set(possible) } : {}) });

it("names the centers stated before and not after, but not one whose own mark went", () => {
  const before = reading(["a", "b", "c"], []);
  expect(statedEnded(before, reading(["a"], []), new Set(), new Set()).centersEnded).toEqual(["b", "c"]);
  expect(statedEnded(before, reading(["a"], []), new Set(["c"]), new Set()).centersEnded).toEqual(["b"]);
});

it("names the sides stated before that can't be E or Z now, but not one that can still be, nor one with words of its own", () => {
  // x stays stated; y lost its statement but can still be E or Z (the drop refuses that); z is opened; w is cis in a new small ring; v can't be E or Z now.
  const before = reading([], ["x", "y", "z", "w", "v"]);
  expect(statedEnded(before, reading([], ["x"], ["x", "y"]), new Set(), new Set(["z", "w"])).sidesEnded).toEqual(["v"]);
  // A reading that does not tell what can be E or Z takes the stated sides as the possible ones: every side that is not stated now has ended.
  expect(statedEnded(before, reading([], ["x"]), new Set(), new Set()).sidesEnded).toEqual(["y", "z", "w", "v"]);
});
