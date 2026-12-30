/** A recording whose setup throws (the window does not mount, or the namer refuses the drawing) still unmounts. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { drawingByName } from "./drawings";
import { recordGrid } from "./gridRun";

const calls = vi.hoisted(() => ({ fail: "mount" as "mount" | "planModel", unmounted: 0 }));

vi.mock("./harness", () => ({
  MountedWindow: class {
    async mount() {
      if (calls.fail === "mount") throw new Error("mount failed");
    }
    planModel(): never {
      throw new Error("drawing not modelled");
    }
    async unmount() {
      calls.unmounted += 1;
    }
  }
}));

afterEach(() => { calls.unmounted = 0; });

describe("a recording whose setup fails", () => {
  it.each([["mount", "mount failed"], ["planModel", "drawing not modelled"]] as const)("unmounts when %s throws", async (fail, message) => {
    calls.fail = fail;
    await expect(recordGrid(drawingByName("charged-labels"), [])).rejects.toThrow(message);
    expect(calls.unmounted).toBe(1);
  });
});
