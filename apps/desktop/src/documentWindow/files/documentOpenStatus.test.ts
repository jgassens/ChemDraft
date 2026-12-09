import { describe, expect, it } from "vitest";
import { formatAlreadyOpenStatus } from "./documentOpenStatus";

describe("formatAlreadyOpenStatus", () => {
  it("says the file is already open, by its name only", () => {
    expect(formatAlreadyOpenStatus("Kept.chemdraft")).toBe("Kept.chemdraft is already open");
    expect(formatAlreadyOpenStatus("/Users/me/Drawings/Kept.chemdraft")).toBe("Kept.chemdraft is already open");
    expect(formatAlreadyOpenStatus("C:\\Drawings\\Kept.cdxml")).toBe("Kept.cdxml is already open");
  });
});
