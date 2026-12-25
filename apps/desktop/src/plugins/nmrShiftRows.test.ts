import { describe, expect, it } from "vitest";

import { peakIdForShiftRow, type NamedFigure } from "./nmrShiftRows";

function figure(peaks: readonly { id: string; ppm: number; atomIndices: number[] }[], key = "f1", nucleus = "1H"): NamedFigure {
  return { key, spectrum: { nucleus, peaks: peaks.map((peak) => ({ ...peak, label: String(peak.ppm) })) } } as unknown as NamedFigure;
}

describe("the peak a Shifts row is about", () => {
  const twoOnOneCarbon = figure([
    { id: "a", ppm: 1.81, atomIndices: [3, 4] },
    { id: "b", ppm: 1.56, atomIndices: [3, 4] }
  ]);

  it("tells two rows on the same atoms apart by their own shift", () => {
    expect(peakIdForShiftRow([twoOnOneCarbon], "¹H", [3, 4], "1.81")).toEqual({ figureKey: "f1", peakId: "a" });
    expect(peakIdForShiftRow([twoOnOneCarbon], "¹H", [3, 4], "1.56")).toEqual({ figureKey: "f1", peakId: "b" });
  });

  it("links nothing when two peaks on the same atoms have the shift as written", () => {
    const same = figure([{ id: "a", ppm: 1.81, atomIndices: [3, 4] }, { id: "b", ppm: 1.81, atomIndices: [3, 4] }]);
    expect(peakIdForShiftRow([same], "¹H", [3, 4], "1.81")).toBeUndefined();
  });

  it("links nothing when two peaks are on the atoms and neither has the row's shift", () => {
    expect(peakIdForShiftRow([twoOnOneCarbon], "¹H", [3, 4], "2.40")).toBeUndefined();
  });

  it("links the one peak on the atoms even when its shift does not match", () => {
    const alone = figure([{ id: "a", ppm: 1.81, atomIndices: [3, 4] }, { id: "c", ppm: 3.5, atomIndices: [7] }]);
    expect(peakIdForShiftRow([alone], "¹H", [3, 4], "9.99")).toEqual({ figureKey: "f1", peakId: "a" });
  });

  it("filters by nucleus first, so a peak of another nucleus on the same atoms does not count", () => {
    const carbon = figure([{ id: "k", ppm: 30, atomIndices: [3, 4] }], "f2", "13C");
    expect(peakIdForShiftRow([twoOnOneCarbon, carbon], "¹³C", [3, 4], "1.81")).toEqual({ figureKey: "f2", peakId: "k" });
  });

  it("links nothing without a nucleus or atoms", () => {
    expect(peakIdForShiftRow([twoOnOneCarbon], undefined, [3, 4], "1.81")).toBeUndefined();
    expect(peakIdForShiftRow([twoOnOneCarbon], "¹H", [], "1.81")).toBeUndefined();
  });
});
