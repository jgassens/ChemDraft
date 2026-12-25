import { describe, expect, it } from "vitest";

import { atomNamesOf, peakIdForShiftRow, splitNamesOfPeaks, type NamedFigure } from "./nmrShiftRows";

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

describe("the splitting each peak's label says", () => {
  const columns = ["Nucleus", "δ (ppm)", "Equiv.", "Mult. (est.)", "Confidence", "Atoms"];
  const figures = [figure([
    { id: "a", ppm: 1.81, atomIndices: [3] }, { id: "b", ppm: 1.56, atomIndices: [3] }, { id: "c", ppm: 3.5, atomIndices: [7] },
    { id: "d", ppm: 4.2, atomIndices: [2] }, { id: "e", ppm: 7.1, atomIndices: [9] }
  ])];
  const row = (shift: string, split: string, atom: string) => ["¹H", shift, "1", split, "high", atom];
  const namesFor = (rows: string[][], headers = columns) =>
    [...splitNamesOfPeaks(figures, [{ columns: headers, rows }], atomNamesOf(figures), "1H").get("f1") ?? []];

  it("is the Mult. (est.) cell of the row about the peak, also for two shifts on one atom", () => {
    expect(namesFor([row("1.81", "dt", "3"), row("1.56", "m", "3"), row("3.50", "br s", "7")])).toEqual([["a", "dt"], ["b", "m"], ["c", "br s"]]);
  });

  it("is none for a peak without a row, with two rows, or with an empty or dashed cell", () => {
    expect(namesFor([row("3.50", "t", "7"), row("3.52", "q", "7"), row("4.20", "—", "2"), row("7.10", " ", "9")])).toEqual([]);
    expect(namesFor([row("4.20", "-", "2"), row("7.10", "–", "9")])).toEqual([]);
  });

  it("is none from a table without the expected columns", () => {
    expect(namesFor([row("3.50", "t", "7")], columns.map((column) => (column === "Mult. (est.)" ? "Split" : column)))).toEqual([]);
  });
});
