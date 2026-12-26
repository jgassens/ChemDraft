// @vitest-environment jsdom

import type { PluginPanelReport, PluginPanelSection } from "@chemdraft/plugin-api";
import { measureTextRun } from "@chemdraft/layout-engine";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NucleusSwitchView } from "../nucleusSwitchView";
import { BAR_ONE_LINE_MIN_WIDTH_PX, NMR_TEXT_SIZE_PX, switchingLine } from "../nmrLook";
import { butanolFigure, butanolReport, carbonFigure, SHIFT_ROWS } from "../nmrLookFixtures";
import { titleSaysMore, unstatedRanges } from "../nmrReportPlan";
import { cssRules, ReportPage } from "./reportPage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../window-manager/tauriEvents", () => ({ listenCurrentWindowEvent: vi.fn(async () => () => undefined) }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let page: ReportPage;
beforeEach(() => { page = new ReportPage(); });
afterEach(() => page.close());

const reportOf = (...sections: unknown[]) => ({ title: "NMR Prediction", sections }) as PluginPanelReport;
const text = (selector: string) => page.find(selector)?.textContent;
const menu = (patch: Partial<NucleusSwitchView> = {}, onSelect = vi.fn(async () => ({ ok: true as const }))) =>
  ({ nucleusSwitch: { view: { options: ["1H", "13C", "19F"], selected: "1H", busy: false, ...patch } as NucleusSwitchView, onSelect, reportKey: 1 } });

describe("a tall report", () => {
  it("scrolls in the page, inside its panel, and in its own window only the window's content does", () => {
    // Every report scrolls by itself; the figure report must not turn that off for the page.
    expect(cssRules(".plugin-report")[0]).toContain("overflow-y: auto");
    expect(cssRules(".plugin-report")[0]).toContain("min-height: 0");
    const look = cssRules(".plugin-report.nmr-window");
    expect(look).toHaveLength(1);
    expect(look[0]).not.toMatch(/overflow|min-height/);
    expect(cssRules(".plugin-panel-content > .plugin-report")[0]).toContain("overflow: visible");
    expect(cssRules(".plugin-panel-content")[0]).toContain("overflow-y: auto");
    // Its boxes keep their height instead of being squeezed into the panel.
    expect(cssRules(".nmr-box")[0]).toContain("flex: none");
    expect(cssRules(".plugin-panel > .plugin-report.nmr-window")[0]).toContain("scrollbar-gutter: stable");
  });
});

describe("while another nucleus is being predicted", () => {
  it("says which one is on the screen and which one is coming, in the place of the Predicted line", () => {
    page.show(butanolReport(), menu());
    expect(text(".nmr-predicted")).toBe("Predicted, in CDCl₃");
    page.show(butanolReport(), menu({ selected: "13C", busy: true }));
    expect(text(".nmr-switching")).toBe("Showing ¹H · predicting ¹³C…");
    // The usual line keeps its place, unseen, so nothing moves.
    expect(text(".nmr-predicted-line")).toBe("Predicted, in CDCl₃");
    expect(page.find(".nmr-predicted-line")!.getAttribute("aria-hidden")).toBe("true");
    expect(cssRules(".nmr-predicted.is-switching .nmr-predicted-line")[0]).toContain("visibility: hidden");
    expect(cssRules(".nmr-switching")[0]).toContain("position: absolute");
    expect(cssRules(".nmr-switching")[0]).toContain("white-space: nowrap");
    page.show(reportOf(carbonFigure([20, 40, 120])), menu({ selected: "13C" }));
    expect(page.find(".nmr-switching")).toBeNull();
    expect(text(".nmr-predicted")).toBe("Predicted, in CDCl₃ · observe 25.14 MHz");
  });

  it("keeps the CF3 limit beside the working line while the 19F spectrum stays on screen", () => {
    const figure = carbonFigure([-70]) as unknown as { title: string; spectrum: { nucleus: string; solvent?: string } };
    figure.title = "Predicted 19F NMR (CF3 only)";
    figure.spectrum.nucleus = "19F";
    figure.spectrum.solvent = undefined;
    page.show(reportOf(figure), menu({ selected: "13C", busy: true }));
    expect(text(".nmr-switching")).toBe("Showing ¹⁹F · predicting ¹³C… (CF₃ only)");
    expect(page.find(".nmr-predicted-line")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("says so from the moment of the choice, before the document window has answered", () => {
    page.show(butanolReport(), menu({}, vi.fn(() => new Promise<{ ok: true }>(() => undefined))));
    const select = page.find<HTMLSelectElement>(".nucleus-menu select")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "19F");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(text(".nmr-switching")).toBe("Showing ¹H · predicting ¹⁹F…");
  });

  it("fits its line beside Reset, also in a window of 300 px", () => {
    const width = Math.max(...[["¹H", "¹³C"], ["¹³C", "¹⁹F"], ["¹⁹F", "¹³C"]].map(([from, to]) =>
      measureTextRun(switchingLine(from!, to!), { fontSizePx: NMR_TEXT_SIZE_PX, fontWeight: 400 })));
    // The row is as wide as the box's inside and reaches 6 px into its padding at both sides; Reset takes 48 px of it.
    const row = (box: number) => box - 2 * 12 + 2 * 6;
    // Centered in the row where the box is not tight, and left of Reset where it is.
    expect(width / 2 + 48).toBeLessThanOrEqual(row(BAR_ONE_LINE_MIN_WIDTH_PX) / 2);
    expect(width).toBeLessThanOrEqual(row(300 - 2 * 6 - 2) - 48 - 4);
    expect(cssRules('.nmr-figure[data-tight="true"] .nmr-switching')[0]).toContain("right: calc(var(--nmr-reset-room) + var(--cd-space-2))");
  });
});

describe("a failed switch", () => {
  const long = Array.from({ length: 40 }, (_, index) => `Sentence ${index} of the reason.`).join("\n");

  it("stands in the flow under the Predicted line, whole, and can be closed", () => {
    page.show(butanolReport(), menu({ error: long }));
    const problem = page.find(".nmr-problem")!;
    expect(problem.querySelector('[role="alert"]')!.textContent).toBe(long);
    expect(problem.parentElement!.className).toBe("nmr-top");
    expect(page.find(".nmr-predicted-row")!.compareDocumentPosition(problem) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(problem.compareDocumentPosition(page.find(".nmr-spectrum")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cssRules(".nmr-problem")[0]).not.toMatch(/position|z-index/);
    expect(cssRules(".nmr-problem-text")[0]).toMatch(/max-height: 110px;[\s\S]*overflow-y: auto;/);
    page.press("Close the message");
    expect(page.find(".nmr-problem")).toBeNull();
    expect(document.activeElement).toBe(page.find(".nucleus-menu select"));
  });
});

describe("nothing is hidden without a sign", () => {
  const ranges = "Estimated range in ppm: 4.2 est. (1.8 to 10.4)";

  it("states an estimate's range in a visible line where no Shifts table states it", () => {
    page.show(reportOf(butanolFigure()));
    expect(text(".nmr-ranges")).toBe(ranges);
    expect(page.find(".nmr-ranges")!.closest("[hidden], .visually-hidden")).toBeNull();
    // A table that has the shift but not its range, or the range of another shift, does not state it.
    const table = (rows: string[][]) => ({ kind: "table", title: "Predicted shifts", columns: ["Nucleus", "δ (ppm)", "Confidence"], rows });
    page.show(reportOf(butanolFigure(), table([["¹H", "≈4.2", "est."], ["¹H", "≈5.0", "est. · range 1.8 to 10.4 ppm"]])));
    expect(text(".nmr-ranges")).toBe(ranges);
    page.show(reportOf(butanolFigure(), table([["¹H", "≈4.2", "est. · range 1.8 to 10.4 ppm"]])));
    expect(page.find(".nmr-ranges")).toBeNull();
    page.show(butanolReport());
    expect(page.find(".nmr-ranges")).toBeNull();
  });

  it("names several such ranges once each", () => {
    const peak = (label: string) => ({ id: label, ppm: 1, intensity: 1, atomIndices: [], label });
    const figure = { kind: "linkedFigure", spectrum: { nucleus: "1H", domain: { min: 0, max: 12 },
      peaks: [peak("est. 4.2 (1.8 to 10.4)"), peak("est. -5 (-9 to 2)"), peak("est. -5 (-9 to 2)"), peak("1.20")] } };
    expect(unstatedRanges(figure as never, []))
      .toBe("Estimated ranges in ppm: 4.2 est. (1.8 to 10.4), -5 est. (-9 to 2)");
  });

  const estimate = (nucleus: string, atoms: number[]) => ({
    kind: "linkedFigure", title: `Predicted ${nucleus} NMR`,
    spectrum: { nucleus, domain: { min: 0, max: 12 }, peaks: [{ id: "p", ppm: 4.2, intensity: 1, atomIndices: atoms, label: "est. 4.2 (1.8 to 10.4)", estimated: true }] }
  });
  const rangeTable = (columns: string[], ...rows: string[][]) => ({ kind: "table", title: "Predicted shifts", columns, rows });
  const rangeLines = () => [...page.container.querySelectorAll(".nmr-figure-box")].map((box) => box.querySelector(".nmr-ranges")?.textContent ?? null);
  const RANGE = "est. · range 1.8 to 10.4 ppm";

  it("hides the line only for the row's own nucleus", () => {
    const columns = ["Nucleus", "δ (ppm)", "Confidence", "Atoms"];
    page.show(reportOf(estimate("1H", [2]), estimate("13C", [2]), rangeTable(columns, ["¹³C", "≈4.2", RANGE, "2"])));
    expect(rangeLines()).toEqual([ranges, null]);
    // A table that names no nucleus cannot say which of two nuclei its row is about.
    page.show(reportOf(estimate("1H", [2]), estimate("13C", [2]), rangeTable(["δ (ppm)", "Confidence"], ["≈4.2", RANGE])));
    expect(rangeLines()).toEqual([ranges, ranges]);
  });

  it("hides the line only in the figure the row belongs to", () => {
    const columns = ["Nucleus", "δ (ppm)", "Confidence", "Atoms"];
    page.show(reportOf(estimate("1H", [2]), estimate("1H", [5]), rangeTable(columns, ["¹H", "≈4.2", RANGE, "2"])));
    expect(rangeLines()).toEqual([null, ranges]);
    // Where the row fits both figures, neither line goes.
    page.show(reportOf(estimate("1H", [2]), estimate("1H", [2]), rangeTable(columns, ["¹H", "≈4.2", RANGE, "2"])));
    expect(rangeLines()).toEqual([ranges, ranges]);
  });

  it("signs the closed heading for a warning in plain words too", () => {
    const aside = (title: string) => [...page.container.querySelectorAll(".nmr-fold-toggle")]
      .find((button) => button.querySelector(".nmr-fold-title")!.textContent === title)?.querySelector(".nmr-fold-aside")?.textContent;
    const notes = (title: string | undefined, body: string) => ({ kind: "text", ...(title ? { title } : {}), body });
    const show = (...sections: unknown[]) => page.show(reportOf(butanolFigure(), ...sections));
    show(notes("Notices", "The solvent was assumed."));
    expect(aside("Notices")).toBe("1");
    show(notes("Notices", "The solvent was assumed.\n\nThe exchange is not modeled."));
    expect(aside("Notices")).toBe("2");
    show(notes("Notices", "Read these:\n• one\n• two\nWarning: three."));
    expect(aside("Notices")).toBe("3");
    show(notes("Source", "Warning: the reference data are sparse here."), notes("Typical-value data", "Coarse values. Caution: no conditions are given."));
    expect([aside("How it was predicted"), aside("Data and credits")]).toEqual(["1 notice", "1 notice"]);
    show({ kind: "keyValue", title: "Prediction", rows: [{ label: "Warning", value: "Model out of date" }, { label: "Engine", value: "x" }] });
    expect(aside("How it was predicted")).toBe("1 notice");
    show(notes("Future analysis", "⚠ Not validated."));
    expect(aside("Future analysis")).toBe("1 notice");
    // Words that only mention warnings are none.
    show(notes("Source", "See the warnings in Notices; no warning applies to this text."), notes("Reference database", "Cautious values."));
    expect([aside("How it was predicted"), aside("Data and credits")]).toEqual([undefined, undefined]);
  });

  it("shows the figure's own title where it says more than the nucleus", () => {
    const fluorine = (title: string) => {
      const figure = carbonFigure([-62.7]) as unknown as { title: string; spectrum: { nucleus: string; domain: object } };
      Object.assign(figure, { title });
      Object.assign(figure.spectrum, { nucleus: "19F", domain: { min: -80, max: -40 } });
      return reportOf(figure);
    };
    page.show(fluorine("Predicted ¹⁹F NMR (CF3 only)"));
    expect(page.find(".nmr-figure-title")).toBeNull();
    expect(text(".nmr-predicted")).toContain("Predicted, CF₃ only, in CDCl₃ · observe");
    expect(page.container.querySelectorAll(".nmr-figure h4")).toHaveLength(1);
    page.show(fluorine("Predicted 19F NMR (CF3 only)"));
    expect(page.find(".nmr-figure-title")).toBeNull();
    expect(text(".nmr-predicted")).toContain("Predicted, CF₃ only, in CDCl₃ · observe");
    page.show(fluorine("Predicted ¹⁹F NMR (Only the trifluoromethyl groups)"));
    expect(text(".nmr-top > h4.nmr-figure-title")).toBe("Predicted ¹⁹F NMR (Only the trifluoromethyl groups)");
    expect(text(".nmr-predicted")).not.toContain("trifluoromethyl");
    page.show(fluorine("Predicted ¹⁹F NMR"));
    expect(page.find(".nmr-figure-title")).toBeNull();
    expect(text(".nmr-figure h4.visually-hidden")).toBe("Predicted ¹⁹F NMR");
    expect(["Predicted 1H NMR", "Predicted ¹H NMR spectrum", undefined].map((title) => titleSaysMore(title, "1H"))).toEqual([false, false, false]);
    expect(titleSaysMore("Synthetic ¹H NMR", "1H")).toBe(true);
  });

  it("does not write the empty labels of a multiplet's other lines beside the atom", () => {
    const figure = butanolFigure() as unknown as { spectrum: { peaks: object[] } };
    figure.spectrum.peaks = ["", "", "1.52 est. (quint; H–D est.)"].map((label, index) => ({ id: `r-line-${index}`, ppm: 1.52, intensity: 1, label, atomIndices: [3], estimated: true }));
    page.show(reportOf(figure));
    expect([...page.container.querySelectorAll(".lf-shift-label")].map((node) => node.textContent)).toEqual(["1.52 est. (quint; H–D est.)"]);
  });
});

describe("Show both", () => {
  it("sends the reader to Shifts for the methods only where the table names them", () => {
    page.show(butanolReport({ alternatives: true }));
    page.choose("Values", "both");
    expect(text(".nmr-compare-note")).toBe("Solid: the values shown (method of each in Shifts) · dashed orange, marked ₕ: HOSE lookup");
    page.show(reportOf(butanolFigure({ alternatives: true })));
    expect(text(".nmr-compare-note")).toBe("Solid: the values shown · dashed orange, marked ₕ: HOSE lookup");
  });
});

describe("the comparison choice and the caption", () => {
  const spectrum = (nucleus: string): PluginPanelReport => reportOf({
    kind: "linkedFigure", title: `Predicted ${nucleus} NMR`, caption: `Caption of ${nucleus}.`,
    spectrum: { nucleus, domain: { min: 0, max: 10 }, reversed: true, comparison: { primaryLabel: "GNN", alternativeLabel: "HOSE lookup" },
      peaks: [{ id: "p", ppm: 3, alternativePpm: 3.2, intensity: 1, atomIndices: [] }] }
  });
  const comparison = () => [...page.container.querySelectorAll("select")].find((select) => [...select.options].some((option) => option.value === "both"))!;
  const both = () => act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(comparison(), "both");
    comparison().dispatchEvent(new Event("change", { bubbles: true }));
  });

  it("carry over to the next nucleus for the NMR predictor", () => {
    page.show(spectrum("1H"));
    both();
    page.show(spectrum("13C"));
    expect(comparison().value).toBe("both");
  });

  it.each(["org.example.other", undefined])("start anew for any other plugin (%s)", (pluginId) => {
    page.show(spectrum("1H"), { pluginId });
    both();
    page.show(spectrum("13C"), { pluginId });
    expect(comparison().value).toBe("primary");
    // Its caption stands under the figure, as it always has: nothing to open, so nothing stays open.
    expect(text(".plugin-report-figure > .plugin-report-caption")).toBe("Caption of 13C.");
    expect(page.container.querySelector("[aria-expanded]:not([aria-haspopup])")).toBeNull();
  });
});

describe("the atoms of the Shifts table", () => {
  const figure = (nucleus: string, elements: string[] | undefined, intensity = 1, shifts: [ppm: number, atom: number][] = [[4, 1]]) => ({
    kind: "linkedFigure", title: `Predicted ${nucleus} NMR`,
    spectrum: { nucleus, domain: { min: 0, max: 10 }, peaks: shifts.map(([ppm, atom]) => ({ id: `p${ppm}`, ppm, intensity, atomIndices: [atom], label: ppm.toFixed(2) })) },
    ...(elements ? { structure: { atoms: elements.map((element, index) => ({ index, element, x: index, y: 0 })), bonds: [{ from: 0, to: 1, order: 1 }] } } : {})
  });
  const table = (rows: [nucleus: string, atoms: string, shift?: string][]) => ({
    kind: "table", title: "Predicted shifts", columns: ["Nucleus", "δ (ppm)", "Equiv.", "Mult. (est.)", "Confidence", "Atoms"],
    rows: rows.map(([nucleus, atoms, shift = "4.00"]) => [nucleus, shift, "1", "s", "high", atoms])
  });
  const atoms = () => {
    const column = [...page.container.querySelectorAll(".nmr-shifts-table th")].findIndex((cell) => cell.textContent === "Atoms");
    return [...page.container.querySelectorAll<HTMLTableRowElement>(".nmr-shifts-table tbody tr")].map((row) => row.cells[column]!.textContent);
  };

  it("are named by the figure of the row's own nucleus", () => {
    page.show(reportOf(figure("13C", ["C", "C"]), figure("1H", ["C", "O"]), figure("15N", ["C", "N"], 2), table([["¹³C", "1"], ["¹H", "1"], ["¹⁵N", "1"], ["³¹P", "1"]])));
    // Hydrogens are a ¹H figure's to state; a nucleus without a figure has the number alone.
    expect(atoms()).toEqual(["C1", "OH", "N1", "1"]);
  });

  it("have their number alone where two figures of the nucleus disagree", () => {
    const shifts: [number, number][] = [[4, 1], [2, 0]];
    page.show(reportOf(figure("1H", ["C", "O"], 1, shifts), figure("1H", ["C", "N"], 1, shifts), table([["¹H", "1"], ["¹H", "0", "2.00"]])));
    expect(atoms()).toEqual(["1", "C0"]);
  });

  it("are never borrowed from another figure of the same nucleus", () => {
    const rows = table([["¹H", "1"], ["¹H", "1", "6.00"], ["¹H", "1", "9.00"]]);
    // The second figure has no drawing: its row has the number alone, and so has a row of neither figure.
    page.show(reportOf(figure("1H", ["C", "O"]), figure("1H", undefined, 1, [[6, 1]]), rows));
    expect(atoms()).toEqual(["OH", "1", "1"]);
    // Each row takes the names of its own figure where both have a drawing.
    page.show(reportOf(figure("1H", ["C", "O"]), figure("1H", ["C", "N"], 1, [[6, 1]]), rows));
    expect(atoms()).toEqual(["OH", "NH", "1"]);
  });
});

describe("a prompt section of the predictor", () => {
  const prompt = { kind: "prompt", id: "ask", rows: 2, maxLength: 200, submitLabel: "Send" } as unknown as PluginPanelSection;

  it("keeps what was typed when a report without a figure and one with it replace each other", () => {
    const area = () => page.container.querySelector("textarea")!;
    page.show(reportOf({ kind: "text", body: "Predicting…" }, prompt), { onAction: vi.fn() });
    const typed = area();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(typed, "half a sentence");
      typed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    typed.focus();
    page.show(reportOf(butanolFigure(), prompt), { onAction: vi.fn() });
    expect(page.find(".nmr-window")).not.toBeNull();
    expect(area()).toBe(typed);
    expect(area().value).toBe("half a sentence");
    expect(document.activeElement).toBe(typed);
    page.show(reportOf(prompt), { onAction: vi.fn() });
    expect(area()).toBe(typed);
    expect(area().value).toBe("half a sentence");
  });

  it("stands in no box of ours in another plugin's report", () => {
    page.show(reportOf(prompt), { pluginId: "org.example.other", onAction: vi.fn() });
    expect(page.container.querySelector(".plugin-report")!.firstElementChild!.className).toContain("plugin-report-composer");
  });
});

describe("the room above the shift labels", () => {
  const highest = () => Math.min(...[...page.container.querySelectorAll(".nmr-strip-label")]
    .map((label) => Number(label.getAttribute("data-strip-bottom")) - Number(label.getAttribute("data-strip-length"))));

  it.each([[380, 6], [700, 6], [870, 12], [900, 12], [1200, 12]])("in a box of %s px is %s px", (width, room) => {
    page.width = width;
    page.show(butanolReport());
    expect(highest()).toBeCloseTo(room, 1);
  });
});

it("the fixture's Shifts table states the range of its estimate", () => {
  expect(SHIFT_ROWS[0]).toContain("est. · low · range 1.8 to 10.4 ppm");
});

describe("the splitting after a shift in the spectrum", () => {
  const COLUMNS = ["Nucleus", "δ (ppm)", "Equiv.", "Mult. (est.)", "Confidence", "Atoms"];
  const row = (shift: string, split: string, atom: string) => ["¹H", shift, "1", split, "medium", atom];
  // The typical O-H estimate has a dash. The names are the table's own, whatever the couplings would give.
  const ROWS = [row("≈4.2", "—", "2"), row("3.64", "m", "1"), row("≈1.52", "dq", "3"), row("≈1.32", "m", "3"), row("1.15", "quint", "0"), row("0.95", "t", "4")];
  const table = (rows = ROWS) => ({ kind: "table", title: "Predicted shifts", columns: COLUMNS, rows });
  const labels = (variant = "primary") => [...page.container.querySelectorAll(`g.lf-peak[data-variant="${variant}"] .nmr-strip-label`)]
    .sort((a, b) => Number(a.getAttribute("data-strip-x")) - Number(b.getAttribute("data-strip-x")));
  const words = (variant?: string) => labels(variant).map((label) => label.textContent);
  const NAMED = ["4.2 est.", "3.64 (m)", "1.52 (dq) est.", "1.32 (m) est.", "1.15 (quint)", "0.95 (t)"];
  const BARE = ["4.2 est.", "3.64", "1.52 est.", "1.32 est.", "1.15", "0.95"];

  it("is the Shifts table's own name, seen and spoken, in the color of the confidence", () => {
    page.show(reportOf(butanolFigure(), table()));
    expect(words()).toEqual(NAMED);
    expect(page.find('[data-peak-id="p1"]')!.getAttribute("aria-label")).toBe("1.15 (quint) ppm");
    expect(page.find('[data-peak-id="p3"]')!.getAttribute("aria-label")).toBe("1.52 (dq) est. ppm");
    expect(labels().map((label) => ["is-good", "is-medium", "is-rough"].find((tier) => label.classList.contains(tier))))
      .toEqual(["is-rough", "is-medium", "is-rough", "is-rough", "is-medium", "is-medium"]);
    expect(labels()[1]!.querySelector(".nmr-strip-split")!.textContent).toBe(" (m)");
  });

  it("is not there for a peak that two rows fit, or in a report without a table", () => {
    page.show(reportOf(butanolFigure(), table([...ROWS, row("3.64", "d", "1")])));
    expect(words()).toEqual(NAMED.map((word) => (word === "3.64 (m)" ? "3.64" : word)));
    page.show(reportOf(butanolFigure()));
    expect(words()).toEqual(BARE);
  });

  it("is not there on the second value of Show both, which the table does not name and no confidence colors", () => {
    page.show(reportOf(butanolFigure({ alternatives: true }), table()));
    page.choose("Values", "both");
    expect(words()).toEqual(NAMED);
    expect(words("alternative").join(" ")).not.toContain("(");
    for (const label of labels("alternative")) expect(label.getAttribute("class")).not.toMatch(/is-(good|medium|rough)/);
  });
});

describe("the spectrometer field", () => {
  const options = () => [...page.find<HTMLSelectElement>('select[aria-label="Field strength"]')!.options].map((option) => option.value);
  const fluorine = () => {
    const figure = carbonFigure([-62.7]) as unknown as { spectrum: { nucleus: string; domain: object } };
    Object.assign(figure.spectrum, { nucleus: "19F", domain: { min: -80, max: -40 } });
    return reportOf(figure);
  };

  it("starts at 100 MHz in the NMR window, and the observe frequency follows", () => {
    page.show(butanolReport());
    expect(options().slice(0, 3)).toEqual(["100", "300", "400"]);
    expect(page.find<HTMLSelectElement>('select[aria-label="Field strength"]')!.value).toBe("100");
    page.show(reportOf(carbonFigure([20, 40])));
    expect(text(".nmr-predicted")).toContain("observe 25.14 MHz");
    expect(page.find(".nmr-spectrum")!.getAttribute("data-observe-frequency-mhz")).toBe("25.14");
    page.show(fluorine());
    expect(text(".nmr-predicted")).toContain("observe 94.09 MHz");
  });

  it("spreads a multiplet three times as wide as at 300 MHz, pointer area and label line with it", () => {
    // The doublet alone: beside its neighbors its pointer area ends halfway to them.
    const alone = butanolFigure() as unknown as { spectrum: { peaks: { id: string }[] } };
    alone.spectrum.peaks = alone.spectrum.peaks.filter(({ id }) => id === "p1");
    page.show(reportOf(alone));
    // The pointer area is the signal's width with 6 px at each side; the label's line stops above the curve in that width.
    const doublet = () => {
      const hit = page.find('[data-peak-id="p1"] .lf-hit')!;
      const from = Number(hit.getAttribute("x")) + 6, span = Number(hit.getAttribute("width")) - 12;
      const end = page.find('[data-peak-id="p1"] .nmr-leader')!.getAttribute("points")!.split(" ").at(-1)!.split(",").map(Number)[1]!;
      const curve = [...page.container.querySelectorAll("path.lf-curve")].flatMap((path) => [...path.getAttribute("d")!.matchAll(/[ML]([\d.]+) ([\d.]+)/g)]);
      const under = curve.filter((point) => Number(point[1]) >= from && Number(point[1]) <= from + span).map((point) => Number(point[2]));
      expect(end).toBeLessThan(Math.min(...under));
      return span;
    };
    const at100 = doublet();
    page.choose("Field strength", "300");
    expect(at100 / doublet()).toBeCloseTo(3, 0);
  });

  it("stays at 300 MHz first for another plugin's figure", () => {
    page.show(butanolReport(), { pluginId: "org.example.other" });
    const select = [...page.container.querySelectorAll("select")].find((candidate) => candidate.options[0]!.textContent!.includes("MHz"))!;
    expect([select.options[0]!.value, select.value]).toEqual(["300", "300"]);
  });
});
