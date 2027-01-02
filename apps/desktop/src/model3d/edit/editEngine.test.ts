// Telling the engine's refusal to settle a five-neighbor center from every other failure, by kind and not by words
// (the real engine's refusal is in fullAtoms.edits.real.test.ts).
import { describe, expect, it } from "vitest";
import { cannotSettle, NotSettled } from "./editEngine";

describe("cannotSettle", () => {
  it("is the engine holding which ligands of a center lie opposite each other, and nothing else", () => {
    const held = new NotSettled("refused", "Rejected UFF step because it would change which ligands lie opposite each other.");
    expect(cannotSettle(held)).toBe(true);
    // The message is the one a settle that ended so always had.
    expect(held.message).toBe("UFF did not settle (refused: Rejected UFF step because it would change which ligands lie opposite each other.)");
    expect(cannotSettle(new NotSettled("refused", "Rejected UFF step because it would invert or flatten a stereocenter."))).toBe(false);
    expect(cannotSettle(new NotSettled("failed"))).toBe(false);
    expect(new NotSettled("failed").message).toBe("UFF did not settle (failed)");
    // The same words in another error are no such refusal.
    expect(cannotSettle(new Error(held.message))).toBe(false);
    expect(cannotSettle(undefined)).toBe(false);
  });
});
