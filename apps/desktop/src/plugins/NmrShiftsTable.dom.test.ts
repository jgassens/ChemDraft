// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginPanelSection } from "@chemdraft/plugin-api";

import { NmrShiftsTable } from "./NmrShiftsTable";
import type { AtomNames, NamedFigure } from "./nmrShiftRows";
import type { NmrFigureHover } from "./types";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type TableSection = Extract<PluginPanelSection, { kind: "table" }>;

const section = {
  kind: "table",
  columns: ["Nucleus", "δ (ppm)", "Equiv.", "Mult. (est.)", "Confidence", "Atoms"],
  rows: [
    ["¹H", "1.81", "2", "m", "high", "3, 4"],
    ["¹H", "1.56", "2", "m", "high", "3, 4"]
  ]
} as unknown as TableSection;
const figures = [{
  key: "f1",
  spectrum: {
    nucleus: "1H",
    peaks: [
      { id: "a", ppm: 1.81, label: "1.81", atomIndices: [3, 4] },
      { id: "b", ppm: 1.56, label: "1.56", atomIndices: [3, 4] }
    ]
  }
}] as unknown as NamedFigure[];
const names: AtomNames = () => ({ elementOf: () => "C", hydrogensOf: () => undefined });

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  container = undefined;
  root = undefined;
});

function draw(hover: NmrFigureHover, onHover: (hover: NmrFigureHover) => void = () => undefined): HTMLTableRowElement[] {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(createElement(NmrShiftsTable, {
    section, names, fallbackNucleus: undefined, figures, hover, onHover, renderTable: () => null
  })));
  return [...container.querySelectorAll<HTMLTableRowElement>("tbody tr")];
}

describe("the Shifts table's link to the peaks of the figure", () => {
  it("gives each of two rows on the same atoms its own peak", () => {
    const rows = draw({ figureKey: null, peakId: null, atomIndex: null });
    expect(rows.map((row) => row.getAttribute("data-peak-id"))).toEqual(["a", "b"]);
  });

  it("lights only the row of the hovered peak", () => {
    expect(draw({ figureKey: "f1", peakId: "a", atomIndex: null }).map((row) => row.classList.contains("is-active"))).toEqual([true, false]);
    act(() => root!.unmount());
    expect(draw({ figureKey: "f1", peakId: "b", atomIndex: null }).map((row) => row.classList.contains("is-active"))).toEqual([false, true]);
  });

  it("lights every row of a hovered atom", () => {
    expect(draw({ figureKey: "f1", peakId: null, atomIndex: 3 }).map((row) => row.classList.contains("is-active"))).toEqual([true, true]);
  });

  it("names its own peak when the pointer enters a row", () => {
    const onHover = vi.fn();
    const rows = draw({ figureKey: null, peakId: null, atomIndex: null }, onHover);
    act(() => { rows[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(onHover).toHaveBeenCalledWith({ figureKey: "f1", peakId: "b", atomIndex: null });
  });
});
