// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginLinkedFigureSpectrum, PluginPanelReport, PluginPanelSection } from "@chemdraft/plugin-api";
import { estimateAnnotationTextWidth, annotationLabelBoxesOverlap, measureTextRun, type AnnotationLabelBox } from "@chemdraft/layout-engine";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PluginReportRenderer } from "./PluginReportRenderer";
import { drawNmrSpectrumAtExportSize, drawSpectrumForExport, type SpectrumDrawingProps } from "./LinkedFigureSpectrum";
import {
  BAR_ONE_LINE_MIN_WIDTH_PX, WIDE_FIGURE_MIN_WIDTH_PX, NMR_MENU_TEXT_SIZE_PX, NMR_PPM_TEXT_SIZE_PX, NMR_STRIP_LABEL_SIZE_PX, NMR_STRUCTURE_ATOM_SIZE_PX, NMR_STRUCTURE_SHIFT_SIZE_PX,
  NMR_TEXT_SIZE_PX, NMR_TEXT_SIZE_VARIABLES, predictedLine, predictedLineParts, stripLabelText, usesNmrLook
} from "./nmrLook";
import { NMR_PREDICTOR_PLUGIN_ID } from "./pluginReportWording";
import { stripProblems } from "./nmrStripChecks";
import { STRIP_LANE_GAP, type PlacedStripLabel } from "./nmrShiftStrip";
import { butanolFigure, butanolReport, carbonFigure, SHIFT_ROWS, structureOf, wordsOfReport } from "./nmrLookFixtures";
import { copySpectrumToClipboard, exportSpectrumFigure } from "./spectrumExport";
import { sanitizeSpectrumSvg, STANDALONE_NMR_SPECTRUM_STYLE, STANDALONE_SPECTRUM_STYLE } from "./spectrumSvgSanitizer";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../window-manager/tauriEvents", () => ({ listenCurrentWindowEvent: vi.fn(async () => () => undefined) }));
vi.mock("../clipboard", () => ({ writeClipboardText: vi.fn(async () => true) }));
vi.mock("./spectrumExport", async (importOriginal) => ({
  ...await importOriginal<typeof import("./spectrumExport")>(),
  copySpectrumToClipboard: vi.fn(async () => "image"), exportSpectrumFigure: vi.fn(async () => "saved"), saveTextFile: vi.fn()
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** jsdom lays nothing out: the boxes get their width from here, and observers report it. */
class FakeResizeObserver {
  static live = new Set<FakeResizeObserver>();
  readonly targets = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) { FakeResizeObserver.live.add(this); }
  observe(target: Element): void { this.targets.add(target); }
  unobserve(target: Element): void { this.targets.delete(target); }
  disconnect(): void { this.targets.clear(); FakeResizeObserver.live.delete(this); }
  report(width: number): void {
    this.callback([...this.targets].map((target) => ({ target, contentRect: { width } }) as unknown as ResizeObserverEntry), this as unknown as ResizeObserver);
  }
}

let boxWidth = 0;
let container: HTMLElement;
let mounted: PluginPanelReport;
let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const width = Number(this.getAttribute("width")) || boxWidth;
    return { left: 0, top: 0, right: width, bottom: 200, width, height: 200 } as DOMRect;
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function mount(report: PluginPanelReport, width: number, props: Record<string, unknown> = { pluginId: NMR_PREDICTOR_PLUGIN_ID }): void {
  if (root) {
    act(() => root!.unmount());
    root = undefined;
    container?.remove();
  }
  boxWidth = width;
  mounted = report;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(createElement(PluginReportRenderer, { report, ...props } as never)));
}

const one = <T extends Element>(selector: string): T => container.querySelector<T>(selector)!;
const all = <T extends Element>(selector: string): T[] => [...container.querySelectorAll<T>(selector)];
const texts = (selector: string): string[] => all(selector).map((node) => node.textContent ?? "");
const click = (element: Element): void => act(() => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const WIDTHS = [300, 380, 700, 1200];
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../App.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** The declarations of the one rule with exactly this selector, outside @media and @supports. */
function cssRule(selector: string): string {
  const found = css.split("}").filter((rule) => rule.split("{").length === 2 && rule.split("{")[0]!.trim() === selector).map((rule) => rule.split("{").at(-1)!);
  expect(found, selector).toHaveLength(1);
  return found[0]!;
}

/** The strip of a spectrum as the page holds it. */
function placedOf(svg: Element): { placed: PlacedStripLabel[]; geometry: { left: number; right: number; labelWidth: number; pitch: number; topPad: number; maxHeight: number }; height: number } {
  const [, , width, height] = svg.getAttribute("viewBox")!.split(" ").map(Number) as [number, number, number, number];
  const placed = [...svg.querySelectorAll<SVGGElement>("g.lf-peak")].flatMap((group): PlacedStripLabel[] => {
    const text = group.querySelector<SVGTextElement>(".nmr-strip-label");
    const line = group.querySelector<SVGPolylineElement>(".nmr-leader");
    if (!text || !line) return [];
    const leader = line.getAttribute("points")!.split(" ").map((pair) => { const [x, y] = pair.split(",").map(Number); return { x: x!, y: y! }; });
    return [{
      key: group.getAttribute("data-peak-id")!, x: Number(text.getAttribute("data-strip-x")), bottom: Number(text.getAttribute("data-strip-bottom")),
      length: Number(text.getAttribute("data-strip-length")), row: Number(text.getAttribute("data-strip-row")), leader, endX: leader[leader.length - 1]!.x
    }];
  });
  return { placed, geometry: { left: 12, right: width - 12, labelWidth: NMR_STRIP_LABEL_SIZE_PX * 1.2, pitch: 22, topPad: 6, maxHeight: 600 }, height };
}

/** Where each peak stands on the page: its shift from the report, put on the axis the ticks and their numbers draw. */
function peakPlaces(svg: Element): Map<string, number> {
  // The full-length tick under each number.
  const full = [...svg.querySelectorAll(".nmr-axis-tick")].filter((line) => Number(line.getAttribute("y2")) - Number(line.getAttribute("y1")) === 12)
    .map((line) => Number(line.getAttribute("x1")));
  // A number at an end of the axis moves in from its tick, so only numbers that stand over their tick are read.
  const read = [...svg.querySelectorAll(".nmr-tick-label")].flatMap((label) => {
    const x = full.find((tick) => Math.abs(tick - Number(label.getAttribute("x"))) < 0.11);
    return x === undefined ? [] : [{ x, ppm: Number(label.textContent) }];
  });
  const xs = read.map((number) => number.x), ppms = read.map((number) => number.ppm);
  expect(xs.length).toBeGreaterThan(1);
  const perPpm = (xs.at(-1)! - xs[0]!) / (ppms.at(-1)! - ppms[0]!);
  const peaks = mounted.sections.flatMap((section) => (section.kind === "linkedFigure" ? (section.spectrum as PluginLinkedFigureSpectrum).peaks : []));
  const place = (ppm: number) => xs[0]! + (ppm - ppms[0]!) * perPpm;
  return new Map(peaks.flatMap((peak) => [[peak.id, place(peak.ppm)] as const, ...(peak.alternativePpm === undefined ? [] : [[`${peak.id}~alternative`, place(peak.alternativePpm)] as const])]));
}

/** No label, no line of another label and no curve touch another label or line, and none of the peaks lacks a label. */
function expectCleanStrip(svg: Element, expectedLabels?: number): ReturnType<typeof placedOf> {
  const drawn = placedOf(svg);
  expect(stripProblems(drawn.placed, peakPlaces(svg), drawn.geometry, drawn.height)).toEqual([]);
  // The last piece of a line ends above the curve at its own x, however high the curve is beside it.
  const paths = [...svg.querySelectorAll<SVGPathElement>("path.lf-curve")].map((path) => [...(path.getAttribute("d") ?? "").matchAll(/[ML]([\d.]+)\s+([\d.]+)/g)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) })));
  for (const label of drawn.placed) {
    const end = label.leader[label.leader.length - 1]!;
    const points = paths.flat().sort((a, b) => a.x - b.x);
    const at = points.filter((point) => Math.abs(point.x - end.x) < 0.051).map((point) => point.y);
    const after = points.findIndex((point) => point.x > end.x);
    const [a, b] = [points[after - 1]!, points[after]!];
    expect(end.y).toBeLessThan(at.length > 0 ? Math.max(...at) : a.y + (b.y - a.y) * (end.x - a.x) / (b.x - a.x));
  }
  if (expectedLabels !== undefined) expect(drawn.placed).toHaveLength(expectedLabels);
  return drawn;
}

describe("the figure of the NMR Prediction window", () => {
  it("is drawn only for the NMR plugin's own figure report", () => {
    const report = butanolReport();
    expect(usesNmrLook(NMR_PREDICTOR_PLUGIN_ID, report)).toBe(true);
    expect(usesNmrLook("org.example.other", report)).toBe(false);
    expect(usesNmrLook(undefined, report)).toBe(false);
    expect(usesNmrLook(NMR_PREDICTOR_PLUGIN_ID, { title: "x", sections: [{ kind: "text", body: "hi" }] } as PluginPanelReport)).toBe(false);
    // Another plugin's figure report is drawn exactly as before: no window frame, the old toolbar, no folds.
    mount(report, 380, { pluginId: "org.example.other" });
    expect(container.querySelector(".nmr-window, .nmr-figure, .nmr-fold")).toBeNull();
    expect(one(".plugin-report").className).toBe("plugin-report");
    expect(container.querySelector(".lf-toolbar")).not.toBeNull();
  });

  it.each(WIDTHS)("has two boxes, a top row of the menu and three actions, and the line that says it is predicted, at %s px", (width) => {
    mount(butanolReport(), width);
    expect(all(".nmr-window > .nmr-box").map((box) => box.className)).toEqual(["nmr-box nmr-figure-box", "nmr-box nmr-sections"]);
    // Without a menu the nucleus name stands in its place, as text.
    expect(one(".nmr-menu-slot").textContent).toBe("¹H NMR");
    expect(texts(".nmr-actions button")).toEqual(["Copy", "Export", "Full size"]);
    expect(one(".nmr-predicted").textContent).toBe("Predicted, in CDCl₃");
    const root = one<HTMLElement>(".nmr-figure");
    expect(root.getAttribute("data-wide")).toBe(width >= 600 ? "true" : "false");
    // The full solvent text goes to "How it was predicted"; the title line is not in the picture's page.
    expect(container.textContent).toContain("CDCl₃ (predominant reference solvent; mixed corpus)");
  });

  it("puts the nucleus menu in the top row, and keeps its accessible name", () => {
    const nucleusSwitch = { view: { options: ["1H", "13C", "19F", "31P"], selected: "1H", busy: false }, onSelect: vi.fn() };
    mount(butanolReport(), 380, { pluginId: NMR_PREDICTOR_PLUGIN_ID, nucleusSwitch });
    const select = one<HTMLSelectElement>(".nmr-menu-slot select");
    expect(select.closest(".nmr-top-row")).not.toBeNull();
    expect(container.querySelector(".nmr-nucleus-name")).toBeNull();
    expect(one(".nmr-menu-slot label").textContent).toBe("Nucleus");
    expect([...select.options].map((option) => option.textContent)).toEqual(["¹H NMR", "¹³C NMR", "¹⁹F NMR", "³¹P NMR"]);
    // A switch's busy sign and failure line have their own place in the top block and move nothing.
    expect(container.querySelector(".nmr-top .nucleus-menu-busy")).not.toBeNull();
  });

  it("says the observe frequency for another nucleus, and only the word Predicted where no solvent is known", () => {
    expect(predictedLine("CDCl₃ (predominant reference solvent; mixed corpus)", "13C", "75.43")).toBe("Predicted, in CDCl₃ · observe 75.43 MHz");
    expect(predictedLine(undefined, "31P", "121.5")).toBe("Predicted · observe 121.5 MHz");
    expect(predictedLine(undefined, "1H", "300")).toBe("Predicted");
    mount({ title: "NMR Prediction", sections: [carbonFigure([20, 40, 120])] } as PluginPanelReport, 380);
    expect(one(".nmr-predicted").textContent).toBe("Predicted, in CDCl₃ · observe 25.14 MHz");
    mount({ title: "NMR Prediction", sections: [{ ...carbonFigure([-5.38]), spectrum: { ...(carbonFigure([-5.38]) as { spectrum: object }).spectrum, nucleus: "31P", solvent: undefined } }] } as PluginPanelReport, 380);
    expect(all(".nmr-predicted").at(-1)!.textContent).toMatch(/^Predicted · observe [\d.]+ MHz$/);
  });

  it("keeps the Predicted line on one line, centered and clear of Reset, from a window of 400 px up", () => {
    // jsdom lays nothing out, so this holds the rules that make it so and the widths they work with.
    const row = cssRule(".nmr-predicted-row"), line = cssRule(".nmr-predicted"), part = cssRule(".nmr-predicted-part");
    const room = Number(/--nmr-reset-room: (\d+)px/.exec(row)![1]);
    // Both side columns always keep Reset's room, so the text is centered, never under Reset, and never moves; the middle
    // one is as wide as its text wants to be, up to all the room between them, and holds no share of itself as a limit.
    expect(row).toContain("grid-template-columns: minmax(var(--nmr-reset-room), 1fr) minmax(0, max-content) minmax(var(--nmr-reset-room), 1fr)");
    expect(row).toContain("column-gap: var(--cd-space-2)");
    expect(row).toContain("margin: var(--cd-space-2) calc(-1 * var(--cd-space-3)) 0");
    expect(line).not.toMatch(/max-width/);
    // Below that it breaks between the two parts only.
    expect(part).toContain("display: inline-block");
    const measure = (text: string) => measureTextRun(text, { fontSizePx: NMR_TEXT_SIZE_PX, fontWeight: 400 });
    // Reset: its text, 5 px on both sides, its border.
    expect(cssRule(".nmr-reset")).toContain("padding: 0 5px");
    expect(measure("Reset") + 2 * 5 + 2).toBeLessThanOrEqual(room);
    // The window is 400 px wide: 6 px around the box, its border of 1 px, its padding of 12 px, of which the row takes back 6.
    const inner = 400 - 2 * 6 - 2 * 1 - 2 * 12 + 2 * 6;
    const free = inner - 2 * room - 2 * 4;
    const longest = measure(predictedLine("CDCl₃ (predominant reference solvent; mixed corpus)", "19F", "282.26"));
    expect(longest * 1.06).toBeLessThanOrEqual(free);
    // Also where a scroll bar keeps 17 px of the window.
    expect(longest).toBeLessThanOrEqual(free - 17);
  });

  it("shows the fluorine CF3 limit in the Predicted line itself, without repeating the title", () => {
    const figure = carbonFigure([-70]) as { title?: string; spectrum: { nucleus: string; solvent?: string } };
    figure.title = "Predicted ¹⁹F NMR (CF3 only)";
    figure.spectrum.nucleus = "19F";
    figure.spectrum.solvent = undefined;
    mount({ title: "NMR Prediction", sections: [figure as unknown as PluginPanelSection] } as PluginPanelReport, 300);
    expect(one(".nmr-predicted").textContent).toMatch(/^Predicted, CF₃ only · observe [\d.]+ MHz$/);
    expect(container.querySelector(".nmr-figure-title")).toBeNull();
    expect(one(".nmr-predicted").textContent).toContain("CF₃ only");
    expect(container.querySelector(".visually-hidden")?.textContent).toBe("Predicted ¹⁹F NMR (CF3 only)");
  });

  it("breaks the Predicted line, where it must, after the dot and nowhere else", () => {
    expect(predictedLineParts("CDCl₃", "19F", "282.26")).toEqual(["Predicted, in CDCl₃ ·", "observe 282.26 MHz"]);
    expect(predictedLineParts("CDCl₃", "1H", "300")).toEqual(["Predicted, in CDCl₃"]);
    mount({ title: "NMR Prediction", sections: [carbonFigure([20, 40, 120])] } as PluginPanelReport, 380);
    expect(texts(".nmr-predicted-part")).toEqual(["Predicted, in CDCl₃ ·", "observe 25.14 MHz"]);
  });

  it("fits the nucleus menu beside Copy, Export and Full size on one line in a window of 400 px", () => {
    const menu = cssRule(".nmr-window .nmr-select-wrap.is-menu select.nmr-select,\n.nmr-figure .nmr-select-wrap.is-menu select.nmr-select");
    expect(menu).toContain("padding: 0 36px 0 var(--cd-space-6)");
    expect(menu).toContain("font-weight: 700");
    expect(cssRule(".nmr-btn")).toContain("padding: 0 var(--cd-space-5)");
    expect(cssRule(".nmr-actions")).toContain("gap: var(--cd-space-3)");
    const widest = Math.max(...["¹H", "¹³C", "¹⁹F", "³¹P"].map((name) => measureTextRun(`${name} NMR`, { fontSizePx: NMR_MENU_TEXT_SIZE_PX, fontWeight: 700 })));
    const buttons = ["Copy", "Export", "Full size"].reduce((sum, text) => sum + measureTextRun(text, { fontSizePx: NMR_TEXT_SIZE_PX, fontWeight: 400 }) + 2 * 10 + 2, 0) + 2 * 6;
    const row = widest + 36 + 12 + 2 + 10 + buttons;
    expect(row).toBeLessThanOrEqual(400 - 2 * 6 - 2 - 2 * 12 - 17);
  });

  it("shows Reset only while zoomed, in the slot at the right end of the line, so the text never moves", () => {
    mount(butanolReport(), 380);
    expect(container.querySelector(".nmr-reset")).toBeNull();
    const line = one(".nmr-predicted");
    act(() => one<HTMLButtonElement>('[aria-label="Zoom in"]').click());
    const reset = one<HTMLButtonElement>(".nmr-reset");
    expect(reset.textContent).toBe("Reset");
    expect(reset.closest(".nmr-reset-slot")).not.toBeNull();
    expect(one(".nmr-predicted")).toBe(line);
    click(reset);
    expect(container.querySelector(".nmr-reset")).toBeNull();
  });
});

describe("the bar under the spectrum", () => {
  it.each(WIDTHS)("has the field menu, Values, and minus and plus, with the right names, at %s px", (width) => {
    mount(butanolReport(), width);
    const bar = one(".nmr-bar");
    expect(one(".nmr-spectrum-box").nextElementSibling).toBe(bar.parentElement);
    const field = one<HTMLSelectElement>('select[aria-label="Field strength"]');
    expect([...field.options].map((option) => option.textContent)).toEqual(["100 MHz", "300 MHz", "400 MHz", "500 MHz", "600 MHz", "700 MHz", "800 MHz", "900 MHz", "1000 MHz"]);
    expect(field.title).toContain("proton frequency");
    const values = one<HTMLSelectElement>('select[aria-label="Values"]');
    expect(values.querySelector("optgroup")!.label).toBe("Values");
    expect([...values.options].map((option) => option.textContent)).toEqual(["GNN only"]);
    // What the short text leaves out is in the menu's title, and under the spectrum while both are shown.
    expect(values.title).toContain("No chemically applicable HOSE lookup values");
    expect(texts(".nmr-bar-zoom button")).toEqual(["−", "+"]);
    // The words stand before the menus only in the wide layout.
    expect(texts(".nmr-bar-word")).toEqual(width >= 600 ? ["Field", "Values"] : []);
    expect(bar.querySelector(".nmr-bar-zoom")!.parentElement).toBe(bar);
    for (const select of all<HTMLSelectElement>(".nmr-select")) {
      expect(select.nextElementSibling!.className).toBe("nmr-select-arrow");
      expect(select.nextElementSibling!.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("has menus about as wide as the text they show, never cut on a line of 400 px and more, with minus and plus at the end", () => {
    // Where the engine knows it, a menu takes the width of the shown text; elsewhere that of its longest choice, held to a limit.
    expect(cssRule(".nmr-bar .nmr-select-wrap select.nmr-select")).toContain("field-sizing: content");
    expect(css).toMatch(/@supports not \(field-sizing: content\) \{\s*\.nmr-bar \.nmr-select-wrap \{\s*max-width: 16em;/);
    const select = cssRule(".nmr-window select.nmr-select,\n.nmr-figure select.nmr-select");
    expect(select).toContain("width: auto");
    expect(select).toContain("padding: 0 28px 0 var(--cd-space-5)");
    // Nothing in the bar grows; the two buttons go to the right end.
    expect(cssRule(".nmr-bar .nmr-select-wrap")).toContain("flex: 0 1 auto");
    expect(cssRule(".nmr-bar-field")).toContain("flex: 0 1 auto");
    expect(cssRule(".nmr-bar-zoom")).toContain("margin-left: auto");
    const text = (value: string) => measureTextRun(value, { fontSizePx: NMR_TEXT_SIZE_PX, fontWeight: 400 });
    const menu = (choices: readonly string[]) => Math.max(...choices.map(text)) + 10 + 28 + 2;
    const field = menu(["300 MHz", "1000 MHz"]), values = menu(["Prefer GNN", "Prefer HOSE", "Show both", "GNN only", "HOSE only"]);
    expect(values).toBeLessThanOrEqual(16 * NMR_TEXT_SIZE_PX);
    const zoom = 2 * 28 + 4;
    // Narrow, at 400 px with a scroll bar of 17 px; and the narrowest box whose bar may not wrap.
    expect(field + 8 + values + 8 + zoom).toBeLessThanOrEqual(400 - 2 * 6 - 2 - 2 * 12 - 17);
    expect(field + 8 + values + 8 + zoom).toBeLessThanOrEqual(BAR_ONE_LINE_MIN_WIDTH_PX - 2 * 12);
    // Wide, with the two words before the menus, in the left two thirds of the narrowest wide box.
    expect(text("Field") + 6 + field + 8 + text("Values") + 6 + values + 8 + zoom).toBeLessThanOrEqual(WIDE_FIGURE_MIN_WIDTH_PX * 2 / 3 - 2 * 12);
  });

  it("is where the spectrum is: narrow under it, wide in the left part beside the structure", () => {
    mount(butanolReport(), 380);
    expect(one(".nmr-plot").contains(one(".nmr-bar"))).toBe(true);
    expect(one(".nmr-plot").contains(one(".lf-structure"))).toBe(false);
    expect(one(".nmr-side").contains(one(".lf-structure"))).toBe(true);
    expect(one(".nmr-spectrum-box").compareDocumentPosition(one(".nmr-bar")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(one(".nmr-bar").compareDocumentPosition(one(".nmr-side")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("changes the field and the comparison through its menus", () => {
    mount(butanolReport(), 380);
    const field = one<HTMLSelectElement>('select[aria-label="Field strength"]');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(field, "600");
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(one<HTMLSelectElement>('select[aria-label="Field strength"]').value).toBe("600");
    const values = one<HTMLSelectElement>('select[aria-label="Values"]');
    expect(values.disabled).toBe(true);
  });

  it("offers the comparison where the plugin has alternatives, and says which trace is which when both are shown", () => {
    mount(butanolReport({ alternatives: true }), 380);
    const values = one<HTMLSelectElement>('select[aria-label="Values"]');
    expect(values.disabled).toBe(false);
    expect([...values.options].map((option) => option.textContent)).toEqual(["Prefer GNN", "Show both"]);
    expect(container.querySelector(".nmr-compare-note")).toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(values, "both");
      values.dispatchEvent(new Event("change", { bubbles: true }));
    });
    // Solid values can be of more than one method, so the line does not name one for them all.
    expect(one(".nmr-compare-note").textContent).toBe("Solid: the values shown (method of each in Shifts) · dashed orange, marked ₕ: HOSE lookup");
    // Both traces are drawn, and the alternative values have their own labels, which follow the same rules.
    expect(all("g.lf-peak[data-variant=alternative]").length).toBe(6);
    const labels = texts(".nmr-strip-label");
    expect(labels.some((text) => /est\./.test(text))).toBe(true);
    expectCleanStrip(one(".nmr-spectrum"), 12);
  });
});

describe("the spectrum", () => {
  it.each(WIDTHS)("labels the 2-butanol shifts upright, in the order of the shifts, none touching anything, at %s px", (width) => {
    mount(butanolReport(), width);
    const svg = one(".nmr-spectrum");
    const drawn = expectCleanStrip(svg, 6);
    const labels = [...svg.querySelectorAll<SVGTextElement>(".nmr-strip-label")];
    const byX = labels.sort((a, b) => Number(a.getAttribute("data-strip-x")) - Number(b.getAttribute("data-strip-x"))).map((label) => label.textContent);
    // High ppm on the left; the table's splitting and then "est." after the number, the range left to the table.
    expect(byX).toEqual(["4.2 est.", "3.64 (m)", "1.52 (m) est.", "1.32 (m) est.", "1.15 (d)", "0.95 (t)"]);
    for (const label of labels) {
      expect(label.getAttribute("transform")).toMatch(/rotate\(-90\)/);
      expect(label.querySelector(".nmr-strip-number")!.textContent).toBe(label.textContent!.replace(/ \(\w+\)| est\./g, ""));
    }
    expect(drawn.placed.length).toBe(6);
    // White page, ticks and no grid lines, numbers and the word ppm below.
    expect(svg.querySelector(".nmr-spectrum-page")!.getAttribute("fill")).toBe("#ffffff");
    expect(all(".nmr-grid")).toHaveLength(0);
    expect(all(".nmr-axis-tick").length).toBeGreaterThan(all(".nmr-tick-label").length);
    expect(one(".nmr-ppm").textContent).toBe("ppm");
    expect(svg.querySelector(".nmr-curve-fill")).not.toBeNull();
    // Every peak is drawn, labeled or not.
    expect(all("g.lf-peak").length).toBe(6);
    expect(container.querySelector(".nmr-omitted-note")).toBeNull();
  });

  it("keeps the text sizes of the window's own numbers, each in one named constant tied to its CSS variable", () => {
    const svg = one<SVGElement>(".nmr-spectrum") ?? (mount(butanolReport(), 380), one<SVGElement>(".nmr-spectrum"));
    for (const node of svg.querySelectorAll<SVGTextElement>(".nmr-strip-label")) expect(node.style.fontSize).toBe(`${NMR_STRIP_LABEL_SIZE_PX}px`);
    for (const node of svg.querySelectorAll<SVGTextElement>(".nmr-tick-label, .nmr-ppm")) expect(node.style.fontSize).toBe(`${NMR_PPM_TEXT_SIZE_PX}px`);
    for (const node of all<SVGTextElement>(".lf-shift-label")) expect(node.style.fontSize).toBe(`${NMR_STRUCTURE_SHIFT_SIZE_PX}px`);
    for (const node of all<SVGTextElement>(".lf-atom-label")) expect(node.style.fontSize).toMatch(new RegExp(`^(${NMR_STRUCTURE_ATOM_SIZE_PX}|${NMR_STRUCTURE_ATOM_SIZE_PX * 0.72}|${NMR_STRUCTURE_ATOM_SIZE_PX * 0.88})(\\.\\d+)?px$`));
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../App.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [variable, size] of Object.entries(NMR_TEXT_SIZE_VARIABLES)) {
      expect([...css.matchAll(new RegExp(`${variable}:\\s*([^;]+);`, "g"))].map(([, value]) => value), variable).toEqual([`${size}px`]);
    }
    // The other plugins' reports keep their one size.
    expect(css.match(/--plugin-report-text-size:\s*12px;/g)).toHaveLength(1);
    expect(NMR_MENU_TEXT_SIZE_PX).toBeGreaterThan(NMR_PPM_TEXT_SIZE_PX);
  });

  it.each(WIDTHS)("labels twenty quinine ¹³C shifts at %s px", (width) => {
    const ppms = [55.60, 158.37, 121.82, 131.36, 145.50, 126.50, 149.40, 117.45, 145.96, 71.78, 65.29, 28.38, 27.15, 43.76, 54.28, 48.86, 24.37, 140.50, 115.07, 103.58];
    mount({ title: "NMR Prediction", sections: [carbonFigure(ppms, "COc1ccc2nccc(C(O)C3CC4CCN3CC4C=C)c2c1")] } as PluginPanelReport, width);
    expectCleanStrip(one(".nmr-spectrum"), 20);
    expect(texts(".nmr-strip-label").sort()).toEqual(ppms.map((ppm) => ppm.toFixed(2)).sort());
  });

  it.each(WIDTHS.filter((width) => width >= 300))("labels sixty ¹³C peaks between 10 and 60 ppm at %s px, none missing", (width) => {
    const ppms = Array.from({ length: 60 }, (_, index) => 10 + ((index * 37) % 60) * 50 / 60 + (index % 7) * 0.03);
    mount({ title: "NMR Prediction", sections: [carbonFigure(ppms)] } as PluginPanelReport, width);
    expectCleanStrip(one(".nmr-spectrum"), 60);
    expect(all("g.lf-peak")).toHaveLength(60);
    expect(container.querySelector(".nmr-omitted-note")).toBeNull();
  });

  it.each(WIDTHS)("labels ten peaks within 0.5 ppm at %s px", (width) => {
    const ppms = Array.from({ length: 10 }, (_, index) => 7.2 + index * 0.05);
    const figure = carbonFigure(ppms) as { spectrum: { nucleus: string; domain: { min: number; max: number } } };
    figure.spectrum.nucleus = "1H";
    figure.spectrum.domain = { min: 0, max: 12 };
    mount({ title: "NMR Prediction", sections: [figure as unknown as PluginPanelSection] } as PluginPanelReport, width);
    expectCleanStrip(one(".nmr-spectrum"), 10);
  });

  it.each(WIDTHS)("labels forty ¹³C peaks within 20 ppm, also the same one twice, at %s px", (width) => {
    const ppms = Array.from({ length: 40 }, (_, index) => 14 + ((index * 13) % 40) * 28 / 40 + (index % 2) * 0.01);
    ppms[3] = ppms[4]!;
    mount({ title: "NMR Prediction", sections: [carbonFigure(ppms)] } as PluginPanelReport, width);
    expectCleanStrip(one(".nmr-spectrum"), 40);
  });

  it("labels one ³¹P peak at -5.38", () => {
    const figure = carbonFigure([-5.38]) as { spectrum: { nucleus: string; domain: { min: number; max: number }; solvent?: string } };
    figure.spectrum.nucleus = "31P";
    figure.spectrum.domain = { min: -20, max: 10 };
    mount({ title: "NMR Prediction", sections: [figure as unknown as PluginPanelSection] } as PluginPanelReport, 380);
    expect(texts(".nmr-strip-label")).toEqual(["-5.38"]);
    expectCleanStrip(one(".nmr-spectrum"), 1);
  });

  it.each([300, 380, 1200])("leaves labels out by one rule for a hundred peaks, says how many, and still draws every peak, at %s px", (width) => {
    const ppms = Array.from({ length: 100 }, (_, index) => 10 + ((index * 53) % 100) * 0.5 + (index % 5) * 0.004);
    const section = carbonFigure(ppms) as { spectrum: { peaks: { estimated?: boolean }[] } };
    section.spectrum.peaks.forEach((peak, index) => { if (index % 6 === 0) peak.estimated = true; });
    mount({ title: "NMR Prediction", sections: [section as unknown as PluginPanelSection] } as PluginPanelReport, width);
    const drawn = expectCleanStrip(one(".nmr-spectrum"));
    expect(all("g.lf-peak")).toHaveLength(100);
    const note = container.querySelector(".nmr-omitted-note");
    if (width < 1000) {
      expect(drawn.placed.length).toBeLessThan(100);
      expect(note!.textContent).toBe(`${100 - drawn.placed.length} peaks not labeled (0 estimated)`);
      // An estimate is never left without a label while a predicted value has one.
      const unlabeledEstimates = all("g.lf-peak.is-estimated").filter((group) => !group.querySelector(".nmr-strip-label")).length;
      expect(unlabeledEstimates).toBe(0);
    } else if (!note) {
      expect(drawn.placed).toHaveLength(100);
    }
    expect(Number(one(".nmr-spectrum").getAttribute("height"))).toBeLessThanOrEqual(600 + 300 + 80);
  });

  it("keeps the labels of the peaks in view clear of everything while zooming", () => {
    mount(butanolReport(), 380);
    for (let step = 0; step < 6; step += 1) {
      act(() => one<HTMLButtonElement>('[aria-label="Zoom in"]').click());
      expectCleanStrip(one(".nmr-spectrum"));
    }
  });

  it("highlights the active label and its line, and focus and hover work as before", () => {
    mount(butanolReport(), 380);
    const group = one<SVGGElement>('g.lf-peak[data-peak-id="p4"]');
    expect(group.getAttribute("tabindex")).toBe("0");
    expect(group.getAttribute("aria-label")).toBe("3.64 (m) ppm");
    act(() => group.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(one('g.lf-peak[data-peak-id="p4"]').classList.contains("is-active")).toBe(true);
    expect(one('g.lf-peak[data-peak-id="p4"] .nmr-leader')).not.toBeNull();
    expect(one('g.lf-atom[data-atom-index="1"]').classList.contains("is-active")).toBe(true);
  });
});

describe("Full size", () => {
  const full = (): HTMLElement => document.querySelector<HTMLElement>(".lf-modal .nmr-figure")!;
  const press = (name: string): void => click([...document.querySelectorAll<HTMLButtonElement>(".nmr-actions button")].find((button) => button.textContent === name)!);

  it("opened from a narrow window on a wide screen is the wide layout, and goes back to the narrow one", async () => {
    mount(butanolReport(), 380);
    expect(one(".nmr-figure").getAttribute("data-wide")).toBe("false");
    boxWidth = 1333;
    press("Full size");
    expect(full().getAttribute("data-wide")).toBe("true");
    expect([...full().querySelectorAll(".nmr-bar-word")].map((node) => node.textContent)).toEqual(["Field", "Values"]);
    // The spectrum is drawn for the box it has there, measured once the layout is the wide one.
    expect(full().querySelector(".nmr-spectrum")!.getAttribute("width")).toBe("1333");
    boxWidth = 380;
    press("Exit full size");
    await act(async () => { await Promise.resolve(); });
    expect(document.querySelector(".lf-modal")).toBeNull();
    expect(one(".nmr-figure").getAttribute("data-wide")).toBe("false");
    expect(one(".nmr-spectrum").getAttribute("width")).toBe("380");
  });

  it("stays the narrow layout where the screen is narrow too, and follows its width", () => {
    mount(butanolReport(), 380);
    press("Full size");
    expect(full().getAttribute("data-wide")).toBe("false");
    boxWidth = 900;
    act(() => { for (const observer of [...FakeResizeObserver.live]) observer.report(900); });
    expect(full().getAttribute("data-wide")).toBe("true");
  });
});

describe("the structure", () => {
  it("writes shifts without ranges, estimates once at the end of a shared label, and OH where the report states the hydrogen", () => {
    mount(butanolReport(), 380);
    const labels = texts(".lf-shift-label");
    expect(labels.sort(), JSON.stringify(labels)).toEqual(["0.95", "1.15", "1.52 / 1.32 est.", "3.64", "4.2 est."].sort());
    // The H stands where ChemDraft's own labels put it: after the O, or before it where the bond comes from the right.
    expect(texts(".lf-atom-label").join("")).toMatch(/^(OH|HO)$/);
    expect(all('.lf-atom-label[data-atom-run="normal"]').length).toBeGreaterThan(0);
    // A ¹³C report says nothing about hydrogens: the letter stays alone.
    mount({ title: "NMR Prediction", sections: [carbonFigure([20, 40, 120])] } as PluginPanelReport, 380);
    expect(all(".lf-atom-label").every((node) => !/H/.test(node.textContent ?? ""))).toBe(true);
  });

  it.each(WIDTHS)("writes every shift of 2-butanol right beside its atom, without a line, at %s px", (width) => {
    for (const report of [butanolReport(), { title: "NMR Prediction", sections: [carbonFigure([23.27, 68.85, 32, 9.73], "CC(O)CC", {})] } as PluginPanelReport]) {
      mount(report, width);
      expect(all(".lf-shift-label").length).toBeGreaterThanOrEqual(4);
      expect(all(".lf-label-leader")).toHaveLength(0);
      act(() => root!.unmount());
      container.remove();
    }
  });

  it("does not move a label when an atom is pointed at", () => {
    mount(butanolReport(), 380);
    const places = () => all(".lf-shift-label").map((node) => [node.textContent, node.getAttribute("x"), node.getAttribute("y")]);
    const before = places();
    act(() => one('g.lf-atom[data-atom-index="1"]').dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(one('g.lf-atom[data-atom-index="1"]').classList.contains("is-active")).toBe(true);
    expect(places()).toEqual(before);
  });

  it("writes OH in a ¹³C figure too where the document's own molecule says so, also with an equal list sent again", () => {
    const report = { title: "NMR Prediction", sections: [carbonFigure([23.27, 68.85, 32, 9.73], "CC(O)CC")] } as PluginPanelReport;
    mount(report, 380);
    expect(texts(".lf-atom-label")).toEqual(["O"]);
    act(() => root!.unmount());
    container.remove();
    const props = (): Record<string, unknown> => ({ pluginId: NMR_PREDICTOR_PLUGIN_ID, figureHydrogens: [[2, 1]] });
    mount(report, 380, props());
    expect(texts(".lf-atom-label").join("")).toMatch(/^(OH|HO)$/);
    const drawn = one(".lf-structure").outerHTML;
    act(() => root!.render(createElement(PluginReportRenderer, { report, ...props() } as never)));
    expect(one(".lf-structure").outerHTML).toBe(drawn);
  });

  it("is a picture on the white page without a frame of its own, with the confidence key centered under it", () => {
    mount(butanolReport(), 380);
    expect(one(".nmr-structure-box").className).toBe("nmr-structure-box");
    expect(one(".nmr-key").textContent).toBe("Confidencegoodmediumrough");
    expect(all(".nmr-key-item").map((item) => item.className)).toEqual(["nmr-key-item is-good", "nmr-key-item is-medium", "nmr-key-item is-rough"]);
    expect(one(".nmr-side").contains(one(".nmr-key"))).toBe(true);
  });

  it.each([300, 380, 700])("fits cholesteryl oleate (45 C) at %s px without sideways scrolling, its shifts and letters apart", (width) => {
    const smiles = "CCCCCCCC/C=C\\CCCCCCCC(=O)O[C@H]1CC[C@@]2(C)C(=CC[C@H]3[C@@H]4CC[C@H]([C@H](C)CCCC(C)C)[C@@]4(C)CC[C@@H]32)C1";
    const structure = structureOf(smiles);
    const ppms = structure.atoms.filter((atom) => atom.element === "C").map((_, index) => 10 + (index * 37) % 160 + index / 100);
    const section = carbonFigure(ppms, smiles) as { spectrum: { peaks: { atomIndices: number[] }[] } };
    const carbons = structure.atoms.filter((atom) => atom.element === "C").map((atom) => atom.index);
    section.spectrum.peaks.forEach((peak, index) => { peak.atomIndices = [carbons[index]!]; });
    mount({ title: "NMR Prediction", sections: [section as unknown as PluginPanelSection] } as PluginPanelReport, width);
    const svg = one<SVGSVGElement>(".lf-structure");
    const [, , viewWidth] = svg.getAttribute("viewBox")!.split(" ").map(Number) as [number, number, number];
    expect(Number(svg.getAttribute("width"))).toBe(viewWidth);
    // As wide as its box, not wider: nothing to scroll sideways.
    expect(viewWidth).toBe(width);
    const boxes: AnnotationLabelBox[] = all<SVGTextElement>(".lf-shift-label").map((node) => {
      const w = estimateAnnotationTextWidth(node.textContent ?? "", NMR_STRUCTURE_SHIFT_SIZE_PX);
      return { x: Number(node.getAttribute("x")), y: Number(node.getAttribute("y")) - NMR_STRUCTURE_SHIFT_SIZE_PX, width: w, height: NMR_STRUCTURE_SHIFT_SIZE_PX * 1.25 };
    });
    for (const [index, box] of boxes.entries()) for (const other of boxes.slice(index + 1)) expect(annotationLabelBoxesOverlap(box, other)).toBe(false);
  });
});

describe("the sections", () => {
  const toggles = (): HTMLButtonElement[] => all<HTMLButtonElement>(".nmr-fold-toggle");
  const body = (button: HTMLButtonElement): HTMLElement => document.getElementById(button.getAttribute("aria-controls")!)!;

  it("are four, all closed at first, with the number of signals and of notices at the right", () => {
    mount(butanolReport(), 380);
    expect(toggles().map((button) => button.querySelector(".nmr-fold-title")!.textContent)).toEqual(["Shifts", "Notices", "How it was predicted", "Data and credits"]);
    expect(toggles().map((button) => button.querySelector(".nmr-fold-aside")?.textContent)).toEqual(["6 signals", "3", undefined, undefined]);
    for (const button of toggles()) {
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(body(button).hidden).toBe(true);
      expect(button.closest("h4")).not.toBeNull();
    }
    click(toggles()[0]!);
    expect(toggles()[0]!.getAttribute("aria-expanded")).toBe("true");
    expect(body(toggles()[0]!).hidden).toBe(false);
  });

  it("have no Notices section when there are no notices", () => {
    mount(butanolReport({ notices: false }), 380);
    expect(toggles().map((button) => button.querySelector(".nmr-fold-title")!.textContent)).toEqual(["Shifts", "How it was predicted", "Data and credits"]);
  });

  it("put each of the plugin's sections where it belongs, word for word, each under a small heading of its own", () => {
    mount(butanolReport(), 380);
    const headings = (fold: number) => [...body(toggles()[fold]!).querySelectorAll(".nmr-block-title")].map((node) => node.textContent);
    expect(headings(2)).toEqual([
      "Prediction", "Source", "Estimate provenance", "About this spectrum", "Rule-estimate legend", "H–D coupling legend", "GNN model", "GNN tiers",
      "Solvent", "Peak height", "About these predictions"
    ]);
    expect(headings(3)).toEqual(["Typical-value data", "Reference database", "Data credits"]);
    expect(body(toggles()[2]!).textContent).toContain("Height = predicted equivalent nuclei (not experimental integration)");
    expect(body(toggles()[2]!).textContent).toContain("CDCl₃ (predominant reference solvent; mixed corpus)");
    // The height sentence is not above the spectrum any more.
    expect(one(".nmr-spectrum-box").textContent).not.toContain("Height =");
    expect(body(toggles()[1]!).textContent).toContain("• Labile OH proton is not predicted. (NMR_LABILE_PROTON_OMITTED)");
  });

  it("find every word of a full plugin report on the page", () => {
    mount(butanolReport(), 380);
    const page = container.textContent!;
    for (const text of wordsOfReport(butanolReport())) {
      // The plugin's outdated wording is corrected in its own window; nothing else is changed.
      expect(page, text).toContain(text.replace(/\n/g, "\n"));
    }
  });

  it("make a section of its own, with its own heading, of a title this code does not know, and count a warning outside Notices", () => {
    const extra: PluginPanelSection[] = [
      { kind: "text", title: "Future analysis", body: "• a warning line\nSecond line." } as PluginPanelSection,
      { kind: "keyValue", title: "Another thing", rows: [{ label: "Key", value: "Value" }] } as PluginPanelSection,
      { kind: "text", body: "An untitled extra text." } as PluginPanelSection
    ];
    mount(butanolReport({ extraSections: extra }), 380);
    const titles = toggles().map((button) => button.querySelector(".nmr-fold-title")!.textContent);
    expect(titles, JSON.stringify(titles)).toEqual(["Shifts", "Notices", "How it was predicted", "Data and credits", "Future analysis", "Another thing", "More information"]);
    expect(toggles()[4]!.querySelector(".nmr-fold-aside")!.textContent).toBe("1 notice");
    expect(container.textContent).toContain("Second line.");
    expect(container.textContent).toContain("An untitled extra text.");
  });

  it("keep prompt and action sections open", () => {
    const controls: PluginPanelSection[] = [{ kind: "actions", id: "go", buttons: [{ id: "run", label: "Run it", commandId: "plugin.x.run", tone: "primary" }] } as PluginPanelSection];
    const report = butanolReport({ extraSections: controls });
    mount(report, 380);
    expect(one(".nmr-controls button").textContent).toBe("Run it");
    expect(one(".nmr-controls").closest("[hidden]")).toBeNull();
  });

  it("show a compact Shifts table that holds 380 px, with the plugin's table whole behind More columns", () => {
    mount(butanolReport(), 380);
    const shifts = body(toggles()[0]!);
    const rows = [...shifts.querySelectorAll<HTMLTableRowElement>(".nmr-shifts-table tbody tr")].map((row) => [...row.cells].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["4.2\u00a0est.", "OH (1.8 to 10.4)", "1 H", "—", "rough"],
      ["3.64", "C1", "1 H", "m", "medium"],
      ["1.52\u00a0est.", "C3", "1 H", "m", "rough"],
      ["1.32\u00a0est.", "C3", "1 H", "m", "rough"],
      ["1.15", "C0", "3 H", "d", "medium"],
      ["0.95", "C4", "3 H", "t", "medium"]
    ]);
    expect([...shifts.querySelectorAll(".nmr-shifts-table th")].map((cell) => cell.textContent)).toEqual(["δ (ppm)", "Atoms", "Count", "Split", "Conf."]);
    expect(shifts.querySelector(".nmr-shifts-table th[title='Confidence']")).not.toBeNull();
    expect(cssRule(".nmr-shifts-table th,\n.nmr-shifts-table td")).toContain("white-space: nowrap");
    expect(cssRule(".nmr-shifts-table th")).toContain("word-break: keep-all");
    expect(all(".nmr-tier.is-rough").length).toBe(3);
    // The value never breaks over two lines, and the plugin's table is complete, in the page, behind the switch.
    expect(all(".nmr-shift-value").every((cell) => cell.className.includes("nmr-shift-value"))).toBe(true);
    const full = one<HTMLElement>(".nmr-shifts-full");
    expect(full.hidden).toBe(true);
    for (const cell of SHIFT_ROWS.flat()) expect(full.textContent, cell).toContain(cell);
    const more = one<HTMLButtonElement>(".nmr-more");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    click(more);
    expect(one<HTMLElement>(".nmr-shifts-full").hidden).toBe(false);
    expect(one(".nmr-more").getAttribute("aria-expanded")).toBe("true");
  });

  it("links each row to its own peak and atoms by ids, even where shift values are equal", () => {
    const report = butanolReport();
    const figure = report.sections.find((section) => section.kind === "linkedFigure") as Extract<PluginPanelSection, { kind: "linkedFigure" }>;
    figure.spectrum.peaks = [
      { id: "peak-a", ppm: 1, intensity: 1, label: "1.00", atomIndices: [0] },
      { id: "peak-b", ppm: 1, intensity: 1, label: "1.00", atomIndices: [1] }
    ];
    const table = report.sections.find((section) => section.kind === "table") as Extract<PluginPanelSection, { kind: "table" }>;
    table.rows = [0, 1, 2].map((index) => SHIFT_ROWS[index]!.map((cell) => cell));
    for (const row of table.rows) row[1] = "1.00";
    table.rows[0]![8] = "0";
    table.rows[1]![8] = "1";
    table.rows[2]![8] = "0, ?";
    mount(report, 380);
    click(toggles()[0]!);
    const rows = all<HTMLTableRowElement>(".nmr-shifts-table tbody tr");
    expect(rows.map((row) => row.getAttribute("data-peak-id"))).toEqual(["peak-a", "peak-b", null]);
    act(() => rows[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(rows[1]!.classList.contains("is-active")).toBe(true);
    expect(one('g.lf-peak[data-peak-id="peak-b"]').classList.contains("is-active")).toBe(true);
    expect(one('g.lf-atom[data-atom-index="1"]').classList.contains("is-active")).toBe(true);
    act(() => one('g.lf-peak[data-peak-id="peak-a"]').dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(rows[0]!.classList.contains("is-active")).toBe(true);
    expect(rows[1]!.classList.contains("is-active")).toBe(false);
    act(() => one('g.lf-atom[data-atom-index="1"]').dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(rows[1]!.classList.contains("is-active")).toBe(true);
    act(() => rows[2]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(rows[2]!.classList.contains("is-active")).toBe(false);
    expect(one(".nmr-shifts").scrollTop).toBe(0);
  });

  it("keeps hover in its own figure, replaces the whole value on each transition, and clears it for a new report", () => {
    const report = butanolReport();
    const sections = report.sections.filter((section) => section.kind === "linkedFigure" || section.kind === "table");
    const proton = sections.find((section) => section.kind === "linkedFigure") as Extract<PluginPanelSection, { kind: "linkedFigure" }>;
    const carbon = carbonFigure([20]) as Extract<PluginPanelSection, { kind: "linkedFigure" }>;
    proton.spectrum.peaks = [{ id: "p0", ppm: 1, intensity: 1, label: "1.00", atomIndices: [0] }];
    carbon.spectrum.peaks = [{ id: "p0", ppm: 20, intensity: 1, label: "20.00", atomIndices: [0] }];
    const table = sections.find((section) => section.kind === "table") as Extract<PluginPanelSection, { kind: "table" }>;
    table.rows = [SHIFT_ROWS[1]!.map((cell) => cell), SHIFT_ROWS[1]!.map((cell) => cell)];
    table.rows[0]![8] = "0";
    table.rows[1]![0] = "¹³C";
    table.rows[1]![1] = "20.00";
    table.rows[1]![8] = "0";
    mount({ ...report, sections: [proton, carbon, table] }, 700);
    click(toggles()[0]!);
    const boxes = all(".nmr-figure-box");
    const atom = (index: number) => boxes[index]!.querySelector('.lf-atom[data-atom-index="0"]')!;
    const peak = (index: number) => boxes[index]!.querySelector('.lf-peak[data-peak-id="p0"]')!;
    const rows = all<HTMLTableRowElement>(".nmr-shifts-table tbody tr");
    act(() => atom(0).dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(atom(0).classList.contains("is-active")).toBe(true);
    expect(atom(1).classList.contains("is-active")).toBe(false);
    act(() => peak(1).dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(peak(0).classList.contains("is-active")).toBe(false);
    expect(peak(1).classList.contains("is-active")).toBe(true);
    expect(atom(0).classList.contains("is-active")).toBe(false);
    act(() => rows[1]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(atom(1).classList.contains("is-active")).toBe(true);
    act(() => rows[0]!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(peak(0).classList.contains("is-active")).toBe(true);
    expect(atom(1).classList.contains("is-active")).toBe(false);
    expect(peak(1).classList.contains("is-active")).toBe(false);
    act(() => root!.render(createElement(PluginReportRenderer, { report: butanolReport(), pluginId: NMR_PREDICTOR_PLUGIN_ID } as never)));
    expect(container.querySelector(".is-active")).toBeNull();
  });

  it("show a table without the expected columns as it is", () => {
    const report = butanolReport();
    const table = report.sections.find((section) => section.kind === "table") as { columns: string[]; rows: string[][] };
    table.columns = ["Atom", "ppm"];
    table.rows = [["1", "1.20"]];
    mount(report, 380);
    expect(container.querySelector(".nmr-shifts-table")).toBeNull();
    expect(body(toggles()[0]!).textContent).toContain("1.20");
  });

  it("follow the plugin's table for another nucleus, with the plugin's own count", () => {
    const table = { kind: "table", title: "Predicted shifts", columns: ["Nucleus", "δ (ppm)", "Equiv.", "Mult. (est.)", "J est. (Hz)", "± σ (ppm)", "Confidence", "Atoms", "Environment"], rows: [["¹³C", "55.60", "2", "—", "—", "1.2", "high · s5, n=40", "3, 4", "C-O"]] };
    mount({ title: "NMR Prediction", sections: [carbonFigure([55.6]), table] } as PluginPanelReport, 380);
    const row = one(".nmr-shifts-table tbody tr");
    expect([...(row as HTMLTableRowElement).cells].map((cell) => cell.textContent)).toEqual(["55.60", "O3, C4", "2", "—", "good"]);
  });
});

describe("the keyboard and the boxes that scroll", () => {
  const sizes = { scrollWidth: 0, clientWidth: 0 };
  beforeEach(() => {
    for (const key of ["scrollWidth", "clientWidth"] as const) {
      Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => sizes[key] });
    }
  });
  afterEach(() => {
    for (const key of ["scrollWidth", "clientWidth"] as const) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  });
  const resize = () => act(() => { for (const observer of [...FakeResizeObserver.live]) observer.report(380); });

  it("makes a table's box a Tab stop only while the table is wider than it", () => {
    Object.assign(sizes, { scrollWidth: 300, clientWidth: 300 });
    mount(butanolReport(), 380);
    click(all<HTMLButtonElement>(".nmr-fold-toggle")[0]!);
    click(one<HTMLButtonElement>(".nmr-more"));
    const boxes = () => [one<HTMLElement>(".nmr-shifts-scroll"), one<HTMLElement>(".nmr-shifts-full .plugin-report-table-scroll")];
    for (const box of boxes()) expect(box.getAttribute("tabindex")).toBeNull();
    sizes.scrollWidth = 500;
    resize();
    for (const box of boxes()) {
      expect(box.getAttribute("tabindex")).toBe("0");
      expect(box.getAttribute("aria-label")).toBeTruthy();
    }
    sizes.scrollWidth = 300;
    resize();
    for (const box of boxes()) expect(box.getAttribute("tabindex")).toBeNull();
  });

  it("draws the window's ring inside the edge of every box that scrolls", () => {
    const rule = cssRule([".plugin-panel-content:focus-visible", ".plugin-panel > .plugin-report:focus-visible",
      ".plugin-report-table-scroll:focus-visible", ".nmr-shifts-scroll:focus-visible"].join(",\n"));
    expect(rule).toMatch(/outline:\s*2px solid var\(--cd-focus-ring-color\)/);
    expect(rule).toMatch(/outline-offset:\s*-2px/);
    expect(css).toMatch(/--cd-focus-ring:\s*0 0 0 2px var\(--cd-focus-ring-color\)/);
  });
});

describe("Copy and Export", () => {
  const OLD_LOOK_CLASSES = [".lf-label-background", ".lf-label-leader", ".lf-tick", ".lf-spectrum:not(.nmr-spectrum)"];
  const parse = (markup: string) => new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
  const exportedAs = async (format: "svg" | "png" | "pdf"): Promise<string> => {
    const before = vi.mocked(exportSpectrumFigure).mock.calls.length;
    click(one<HTMLButtonElement>('.nmr-actions [aria-haspopup="menu"]'));
    const item = all<HTMLButtonElement>('[role="menuitem"]').find((button) => button.textContent === format.toUpperCase())!;
    await act(async () => { item.click(); });
    const calls = vi.mocked(exportSpectrumFigure).mock.calls;
    expect(calls).toHaveLength(before + 1);
    expect(calls.at(-1)![0]).toBe(format);
    return calls.at(-1)![1];
  };

  it("draw a figure in the NMR look as the window draws it: Copy, SVG, PNG and PDF", async () => {
    mount(butanolReport(), 380);
    click(one<HTMLButtonElement>(".nmr-actions button"));
    const copied = vi.mocked(copySpectrumToClipboard).mock.calls[0]![0];
    const files = { svg: await exportedAs("svg"), png: await exportedAs("png"), pdf: await exportedAs("pdf") };
    for (const [what, markup] of Object.entries({ copy: copied, ...files })) {
      const svg = parse(markup);
      expect(svg.classList.contains("nmr-spectrum"), what).toBe(true);
      expect(markup, what).toBe(copied);
      // The window's picture: upright labels in a strip, est. after an estimate, a fill under the curve.
      expect([...svg.querySelectorAll(".nmr-strip-label")].map((label) => label.textContent)).toContain("4.2 est.");
      expect(svg.querySelector(".nmr-curve-fill"), what).not.toBeNull();
      for (const selector of OLD_LOOK_CLASSES) expect(svg.querySelector(selector), `${what} ${selector}`).toBeNull();
      expect(svg.querySelector("style")!.textContent).toBe(STANDALONE_NMR_SPECTRUM_STYLE);
      expect(markup).not.toContain(STANDALONE_SPECTRUM_STYLE);
      // The size of the export, not that of the window, with the note above the labels.
      const [left, top, width, height] = svg.getAttribute("viewBox")!.split(" ").map(Number) as [number, number, number, number];
      expect([left, width], what).toEqual([0, 680]);
      expect(top).toBeLessThan(0);
      expect(svg.getAttribute("width")).toBe("680");
      expect(Number(svg.getAttribute("height"))).toBe(height);
      const notes = [...svg.querySelectorAll(".lf-spectrum-note")].map((note) => note.textContent);
      expect(notes[0]).toContain("Height = predicted equivalent nuclei");
      expect(notes.join(" ")).toContain("peaks labeled est. are estimates");
      expect(sanitizeSpectrumSvg(markup)).toBe(markup);
    }
  });

  it("show the curve of a hovered peak as highlighted in the picture, and nothing highlighted otherwise", () => {
    mount(butanolReport(), 380);
    click(one<HTMLButtonElement>(".nmr-actions button"));
    const plain = parse(vi.mocked(copySpectrumToClipboard).mock.calls[0]![0]);
    expect(plain.querySelectorAll(".lf-curve.is-active")).toHaveLength(0);
    expect(plain.querySelectorAll(".lf-peak.is-active")).toHaveLength(0);
    act(() => { one('[data-peak-id="p4"]').dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    click(one<HTMLButtonElement>(".nmr-actions button"));
    const hovered = parse(vi.mocked(copySpectrumToClipboard).mock.calls[1]![0]);
    expect(hovered.querySelectorAll(".lf-curve.is-active")).toHaveLength(1);
    expect([...hovered.querySelectorAll(".lf-peak.is-active")].map((group) => group.getAttribute("data-peak-id"))).toEqual(["p4"]);
    // Everything else is the picture without a hover.
    hovered.querySelector(".lf-curve.is-active")!.remove();
    hovered.querySelector(".lf-peak.is-active")!.classList.remove("is-active");
    expect(hovered.outerHTML).toBe(plain.outerHTML);
  });

  it("hand Copy the same figure as objects in one group, none of the pointer's highlight in them, and no objects for another plugin's figure", () => {
    mount(butanolReport(), 380);
    click(one<HTMLButtonElement>(".nmr-actions button"));
    const plain = vi.mocked(copySpectrumToClipboard).mock.calls[0]![2];
    act(() => { one('[data-peak-id="p4"]').dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    click(one<HTMLButtonElement>(".nmr-actions button"));
    expect(vi.mocked(copySpectrumToClipboard).mock.calls[1]![2]).toBe(plain);
    const payload = JSON.parse(plain!) as { kind: string; objects: { type: string; text?: string }[]; selectionIds: string[] };
    expect(payload.kind).toBe("chemdraft-selection");
    expect(payload.objects.filter((object) => object.type === "group")).toHaveLength(1);
    expect(payload.objects.map((object) => object.text)).toContain("4.2 est.");
    expect(payload.objects.some((object) => object.type === "text" && /predicted equivalent nuclei/.test(object.text!))).toBe(true);
    vi.mocked(copySpectrumToClipboard).mockClear();
    mount(butanolReport(), 380, { pluginId: "org.example.other" });
    click(all<HTMLButtonElement>(".lf-btn").find((button) => button.textContent === "Copy")!);
    expect(vi.mocked(copySpectrumToClipboard).mock.calls[0]![2]).toBeUndefined();
  });

  it("draw another plugin's figure as they always did, in the usual picture and note", async () => {
    mount(butanolReport(), 380, { pluginId: "org.example.other" });
    click(all<HTMLButtonElement>(".lf-btn").find((button) => button.textContent === "Copy")!);
    const copied = vi.mocked(copySpectrumToClipboard).mock.calls[0]![0];
    const svg = parse(copied);
    expect(svg.classList.contains("nmr-spectrum")).toBe(false);
    expect(svg.querySelector("style")!.textContent).toBe(STANDALONE_SPECTRUM_STYLE);
    expect(svg.getAttribute("viewBox")).toBe("0 0 680 240");
    expect(copied).not.toContain("nmr-");
    expect(svg.querySelector(".lf-label-background")).not.toBeNull();
    // One line in its place, however long.
    const notes = [...svg.querySelectorAll(".lf-spectrum-note")];
    expect(notes).toHaveLength(1);
    expect([notes[0]!.getAttribute("x"), notes[0]!.getAttribute("y")]).toEqual(["18", "11"]);
    // Export takes the same picture.
    click(all<HTMLButtonElement>(".lf-btn").find((button) => button.textContent === "Export")!);
    await act(async () => { all<HTMLButtonElement>('[role="menuitem"]').find((button) => button.textContent === "SVG")!.click(); });
    expect(vi.mocked(exportSpectrumFigure).mock.calls.at(-1)![1]).toBe(copied);
  });

  it("draws the new style at the export's size, from the same drawing component as the window", () => {
    const section = butanolFigure() as { spectrum: { peaks: { id: string; ppm: number; intensity: number; label: string; atomIndices: number[]; estimated?: boolean }[] } };
    const peaks = section.spectrum.peaks.map((peak) => ({
      key: peak.id, sourceId: peak.id, ppm: peak.ppm, intensity: peak.intensity, label: peak.label, atomIndices: peak.atomIndices, estimated: peak.estimated, variant: "primary" as const
    }));
    const props: SpectrumDrawingProps = { nucleus: "1H", peaks, view: { min: 0, max: 5 }, reversed: true, observeMHz: 300, alternativeSuffix: "", note: "n", activePeakIds: new Set() };
    const nmr = drawNmrSpectrumAtExportSize(props);
    const plain = drawSpectrumForExport(props);
    expect(nmr.getAttribute("viewBox")!.split(" ")[2]).toBe("680");
    expect(nmr.getAttribute("width")).toBeNull();
    expect([...nmr.querySelectorAll(".nmr-strip-label")].map((node) => node.textContent)).toContain("4.2 est.");
    expect(plain.querySelector(".nmr-strip-label")).toBeNull();
    expect(plain.getAttribute("viewBox")).toBe("0 0 680 240");
    const drawn = placedOf(nmr);
    const places = new Map(peaks.map((peak) => [peak.key, 12 + (5 - peak.ppm) / 5 * (680 - 24)]));
    expect(stripProblems(drawn.placed, places, drawn.geometry, drawn.height)).toEqual([]);
  });
});

describe("the words of a shift label", () => {
  it("puts the number first and est. after it, and drops the range", () => {
    expect(stripLabelText("est. 4.2 (1.8 to 10.4)", true)).toBe("4.2 est.");
    expect(stripLabelText("1.32 est.", true)).toBe("1.32 est.");
    expect(stripLabelText("3.64", false)).toBe("3.64");
    // The plugin marks the peak as an estimate but its text has no est.: it is added.
    expect(stripLabelText("1.32", true)).toBe("1.32 est.");
    expect(stripLabelText("est. 4.2 (1.8 to 10.4) ×2", true)).toBe("4.2 est. ×2");
    expect(stripLabelText("1.30 est. (HOSE lookup)", true)).toBe("1.30 est. (HOSE lookup)");
    expect(STRIP_LANE_GAP).toBeGreaterThan(1.2);
  });
});
