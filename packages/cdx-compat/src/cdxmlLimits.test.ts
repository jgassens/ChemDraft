import { describe, expect, it } from "vitest";
import * as limitsModule from "./cdxmlLimits";

// Unmocked: these are the values production runs with.
describe("CDXML production caps (#442)", () => {
  it("pins every production cap", () => {
    expect({ ...limitsModule.cdxmlLimits }).toEqual({
      colorTable: 65_534, objectColorTableCopies: 65_536,
      fontTable: 65_535, fontId: 65_535, captionRuns: 65_535, documentCaptionRuns: 262_144,
      textFontTableCopies: 16_384, textFontTableCopyChars: 1_048_576,
      rootPageAttributeCopyChars: 1_048_576,
      reactionReferenceExpansions: 4_096, reactionUnresolvedWarningThreshold: 20, coordinateListChars: 350_000
    });
  });

  it("covers the longest full-precision curve the binary codec can decode", () => {
    const longestCoordinate = "-32767.999969482422";
    expect(longestCoordinate).toHaveLength(19);
    const longestCurve = Array.from({ length: 8_191 }, () => `${longestCoordinate} ${longestCoordinate}`).join(" ");
    expect(longestCurve).toHaveLength(8_191 * (2 * 19 + 1) + 8_190);
    expect(longestCurve).toHaveLength(327_639);
    expect(limitsModule.cdxmlLimits.coordinateListChars).toBeGreaterThan(longestCurve.length);
  });

  it("cannot be mutated, and the module exports no override", () => {
    expect(Object.isFrozen(limitsModule.cdxmlLimits)).toBe(true);
    const limits = limitsModule.cdxmlLimits as unknown as Record<string, number>;
    expect(() => { limits.colorTable = 1; }).toThrow(TypeError);
    expect(() => { delete limits.fontTable; }).toThrow(TypeError);
    expect(() => { limits.extra = 1; }).toThrow(TypeError);
    expect(limitsModule.cdxmlLimits.colorTable).toBe(65_534);
    expect(Object.keys(limitsModule).sort()).toEqual(["cdxmlLimits"]);
  });
});
