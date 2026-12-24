// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import type { PluginLinkedFigureSpectrum, PluginLinkedFigureStructure } from "@chemdraft/plugin-api";
import { annotationLabelBoxesOverlap, estimateAnnotationTextWidth, type AnnotationLabelBox } from "@chemdraft/layout-engine";
import { act, createElement, Profiler, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REPORT_TEXT_SIZE_PX } from "./LinkedFigureSpectrum";
import { LinkedFigureView } from "./LinkedFigureView";
import { PluginReportRenderer } from "./PluginReportRenderer";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../window-manager/tauriEvents", () => ({ listenCurrentWindowEvent: vi.fn(async () => () => undefined) }));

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
    this.callback([...this.targets].map((target) => ({ target, contentRect: { width } as DOMRectReadOnly } as ResizeObserverEntry)),
      this as unknown as ResizeObserver);
  }
}

let boxWidth = 0;
let container: HTMLElement;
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(element: ReturnType<typeof createElement>, width: number): void {
  boxWidth = width;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
}

function resize(width: number, windowWidth = window.innerWidth + width - boxWidth): void {
  boxWidth = width;
  vi.stubGlobal("innerWidth", windowWidth);
  act(() => { for (const observer of [...FakeResizeObserver.live]) observer.report(width); });
}

const one = <T extends Element>(selector: string): T => document.querySelector<T>(selector)!;
const all = <T extends Element>(selector: string): T[] => [...document.querySelectorAll<T>(selector)];
const button = (name: string): HTMLButtonElement => all<HTMLButtonElement>("button").find((item) => item.textContent === name)!;

function textBox(node: SVGTextElement): AnnotationLabelBox {
  const size = REPORT_TEXT_SIZE_PX;
  const width = estimateAnnotationTextWidth(node.textContent ?? "", size);
  const centered = node.getAttribute("text-anchor") === "middle";
  const middle = node.getAttribute("dominant-baseline") === "central";
  return {
    x: Number(node.getAttribute("x")) - (centered ? width / 2 : 0),
    y: Number(node.getAttribute("y")) - (middle ? size * 0.625 : size),
    width, height: size * 1.25
  };
}

function expectApart(boxes: readonly AnnotationLabelBox[]): void {
  boxes.forEach((box, index) => {
    for (const other of boxes.slice(index + 1)) expect(annotationLabelBoxesOverlap(box, other)).toBe(false);
  });
}

function expectInFrame(svg: SVGSVGElement, boxes: readonly AnnotationLabelBox[]): void {
  const [left, top, width, height] = svg.getAttribute("viewBox")!.split(" ").map(Number);
  for (const box of boxes) {
    expect(box.x).toBeGreaterThanOrEqual(left);
    expect(box.y).toBeGreaterThanOrEqual(top);
    expect(box.x + box.width).toBeLessThanOrEqual(left + width);
    expect(box.y + box.height).toBeLessThanOrEqual(top + height);
  }
}

/** Everything the figure promises at a width: real pixels, one text size, nothing overlapping or cut. */
function expectReadable(width: number): void {
  const spectrum = one<SVGSVGElement>(".lf-spectrum");
  const structure = one<SVGSVGElement>(".lf-structure");
  for (const svg of [spectrum, structure]) {
    const [, , viewWidth, viewHeight] = svg.getAttribute("viewBox")!.split(" ").map(Number);
    expect([Number(svg.getAttribute("width")), Number(svg.getAttribute("height"))]).toEqual([viewWidth, viewHeight]);
    expect(viewWidth).toBe(width);
    expect(svg.getAttribute("style")).toBeNull();
    for (const text of svg.querySelectorAll<SVGTextElement>("text")) expect(text.style.fontSize).toBe(`${REPORT_TEXT_SIZE_PX}px`);
    for (const span of svg.querySelectorAll<SVGElement>("tspan, g")) expect(span.style.fontSize).toBe("");
  }
  expect(all<HTMLElement>(".lf-root, .lf-root :not(svg, svg *)").every((element) => element.style.fontSize === "")).toBe(true);

  const height = Number(spectrum.getAttribute("height"));
  expect(height).toBeGreaterThanOrEqual(220);
  // Taller than the usual height only for the rows that peak labels need, and then no taller than 600.
  expect(height).toBeLessThanOrEqual(600);
  const texts = (selector: string) => all<SVGTextElement>(selector).map(textBox);
  const ticks = texts(".lf-tick-label"), caption = texts(".lf-axis-caption"), peaks = texts(".lf-peak-label");
  expect(ticks.length).toBeGreaterThanOrEqual(2);
  expectInFrame(spectrum, [...ticks, ...caption, ...peaks]);
  expectApart([...ticks, ...caption]);
  expectApart(peaks);
  const axis = Number(one(".lf-axis").getAttribute("y1"));
  for (const label of peaks) expect(label.y + label.height).toBeLessThanOrEqual(axis);
  for (const label of ticks) expect(label.y).toBeGreaterThanOrEqual(axis);
  // The line above the spectrum is text of the page and cannot meet the drawing.
  expect(one(".lf-spectrum-note").closest("svg")).toBeNull();
  expect(one(".lf-spectrum-note").compareDocumentPosition(spectrum) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  const shifts = texts(".lf-shift-label"), letters = texts(".lf-atom-label");
  expectInFrame(structure, [...shifts, ...letters]);
  expectApart(shifts);
  for (const shift of shifts) for (const letter of letters) expect(annotationLabelBoxesOverlap(shift, letter)).toBe(false);
}

const drawing = (smiles: string): PluginLinkedFigureStructure => {
  const { atoms, bonds } = depictSmiles2D(smiles);
  return {
    atoms: atoms.map((atom, index) => ({ ...atom, index })),
    bonds: bonds.map((bond) => ({ ...bond, order: bond.order === "double" ? 2 : 1 }))
  };
};
const aspirin = drawing("CC(=O)Oc1ccccc1C(=O)O");

// Synthetic values for layout only; they are not predictions.
const spread = (nucleus: string, min: number, max: number, count: number, extra: Partial<PluginLinkedFigureSpectrum["peaks"][number]> = {}):
PluginLinkedFigureSpectrum => ({
  nucleus, domain: { min, max }, reversed: true, solvent: "CDCl₃ (predominant reference solvent; mixed corpus)",
  comparison: { primaryLabel: "GNN", alternativeLabel: "HOSE" },
  peaks: Array.from({ length: count }, (_, index) => ({
    id: `p${index}`, ppm: min + (max - min) * ((index * 0.381966 + 0.5) % 1), intensity: index % 3 + 1,
    atomIndices: [index % aspirin.atoms.length], ...extra
  }))
});
const spectra: Record<string, PluginLinkedFigureSpectrum> = {
  "1H with couplings": spread("1H", 0, 12, 8, { couplings: [{ jHz: 7, partnerCount: 2 }] }),
  "13C": spread("13C", 0, 220, 9),
  "31P": spread("31P", -250, 250, 2),
  "19F": spread("19F", -220.5, 40.25, 5),
  "one peak": spread("1H", 6, 8.5, 1),
  "sixty peaks": spread("13C", 0, 220, 60)
};
const both = (spectrum: PluginLinkedFigureSpectrum): PluginLinkedFigureSpectrum => ({
  ...spectrum, peaks: spectrum.peaks.map((peak, index) => ({ ...peak, estimated: index % 3 === 0, alternativePpm: peak.ppm * 0.97 }))
});
const figure = (spectrum: PluginLinkedFigureSpectrum, mode: "primary" | "both" = "primary", structure = aspirin) =>
  createElement(LinkedFigureView, { spectrum, structure, defaultComparisonMode: mode });

describe("the figure at its real size", () => {
  it.each(Object.keys(spectra).flatMap((name) => [300, 420, 700, 1300].map((width) => ({ name, width }))))(
    "draws $name for $width px with one text size, nothing overlapping and nothing cut off", ({ name, width }) => {
      mount(figure(spectra[name]), width);
      expectReadable(width);
      for (let step = 0; step < 25; step += 1) {
        act(() => one<HTMLButtonElement>('[aria-label="Zoom in"]').click());
        expectReadable(width);
        const ticks = all(".lf-tick-label").map((tick) => Number(tick.textContent)).sort((a, b) => a - b);
        // Even steps, also when zoomed in as far as it goes.
        for (let index = 2; index < ticks.length; index += 1) {
          expect(ticks[index] - ticks[index - 1]).toBeCloseTo(ticks[1] - ticks[0], 6);
        }
      }
    }
  );

  it.each([234, 300, 420, 700, 1300])("makes room for both methods and rule estimates at %s px", (width) => {
    mount(figure(both(spectra["1H with couplings"]), "both"), width);
    expectReadable(width);
    expect(one(".lf-spectrum-note").textContent).toBe(
      "Height = predicted equivalent nuclei (not experimental integration) · gray dashed = rule-estimated · dashed orange = HOSE");
    for (const shifts of all('[data-atom-index="0"]')) {
      expect([...shifts.querySelectorAll(".lf-shift-label")].map((line) => line.textContent).join(" / ")).toMatch(/^\S+ \/ \S+ \(HOSE\)$/);
    }
  });

  it("gives every label the row it needs, up to a limit of height", () => {
    const crowded = { ...spectra["sixty peaks"], peaks: spectra["sixty peaks"].peaks.map((peak, index) => ({ ...peak, ppm: 100 + index / 1000 })) };
    const drawn = [300, 1300].map((width) => {
      mount(figure(crowded), width);
      const count = all(".lf-peak-label").length;
      expect(all(".lf-peak")).toHaveLength(60);
      expectReadable(width);
      const height = Number(one(".lf-spectrum").getAttribute("height"));
      act(() => root!.unmount());
      container.remove();
      return { count, height };
    });
    // Sixty labels at one place need more rows than 600 px has: the 30 that fit are the tallest peaks'.
    expect(drawn).toEqual([{ count: 30, height: 600 }, { count: 30, height: 600 }]);
  });

  it.each([300, 420, 700, 1300])("shows all ten labels of ten equal peaks within 0.9 ppm at %s px", (width) => {
    const ten: PluginLinkedFigureSpectrum = {
      ...spectra["13C"], domain: { min: 0, max: 200 },
      peaks: Array.from({ length: 10 }, (_, index) => ({ id: `t${index}`, ppm: 120 + index / 10, intensity: 1, atomIndices: [index] }))
    };
    mount(figure(ten), width);
    // The 680 x 240 drawing of before showed all ten; a narrower one needs the same ten rows.
    expect(all(".lf-peak-label")).toHaveLength(10);
    expectReadable(width);
    // Nothing is made taller than the labels need: no peaks, the usual height.
    act(() => root!.unmount());
    container.remove();
    mount(figure({ ...ten, peaks: ten.peaks.slice(0, 2) }), width);
    expect(Number(one(".lf-spectrum").getAttribute("height"))).toBe(Math.round(Math.min(440, Math.max(220, width * 240 / 680))));
  });

  it.each([
    ["benzene", "c1ccccc1"], ["estradiol", "CC12CCC3C(C1CCC2O)CCC4=C3C=CC(=C4)O"], ["octadecane", "CCCCCCCCCCCCCCCCCC"]
  ])("scales the bonds of %s, never its text, and does not blow it up in a wide window", (name, smiles) => {
    const structure = drawing(smiles);
    const spectrum = { ...spectra["13C"], peaks: structure.atoms.map((_, index) => ({ id: `c${index}`, ppm: 20 + index * 6, intensity: 1, atomIndices: [index] })) };
    const bond = (): number => {
      const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((key) => Number(one(".lf-bond line").getAttribute(key)));
      return Math.hypot(x2 - x1, y2 - y1);
    };
    const lengths = [300, 420, 700, 1300].map((width) => {
      mount(figure(spectrum, "primary", structure), width);
      expectReadable(width);
      expect(all(".lf-shift-label")).toHaveLength(structure.atoms.length);
      const length = bond();
      act(() => root!.unmount());
      container.remove();
      return length;
    });
    expect(lengths[3]).toBeLessThan(49);
    expect(lengths[3]).toBeGreaterThan(47);
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
    expect(lengths[0]).toBeGreaterThan(name === "octadecane" ? 12 : 26);
  });

  it("sets the lines of one atom's thousands of assignments in a single pass", () => {
    const many: PluginLinkedFigureSpectrum = {
      ...spectra["13C"],
      peaks: Array.from({ length: 2000 }, (_, index) => ({ id: `m${index}`, ppm: 10 + index / 20, intensity: 1, atomIndices: [0] }))
    };
    const lastIndexOf = vi.spyOn(Array.prototype, "lastIndexOf");
    mount(figure(many), 700);
    const text = one('[data-atom-index="0"]').textContent ?? "";
    expect((text.match(/ \/ /g) ?? []).length).toBeGreaterThan(1000);
    // Looking up the last place of each line in the whole list of parts was one scan per line.
    expect(lastIndexOf.mock.contexts.filter((list) => (list as unknown[]).length > 100)).toHaveLength(0);
  });

  it("falls back to 680 px where nothing can be measured", () => {
    mount(figure(spectra["13C"]), 0);
    expectReadable(680);
    act(() => root!.unmount());
    vi.stubGlobal("ResizeObserver", undefined);
    mount(figure(spectra["13C"]), 0);
    expectReadable(680);
  });
});

describe("following the width of the window", () => {
  it("draws once for the measured width, before anything can be painted", () => {
    const widths = new Set<string>();
    const setAttribute = Element.prototype.setAttribute;
    vi.spyOn(Element.prototype, "setAttribute").mockImplementation(function (this: Element, name: string, value: string) {
      if (name === "viewBox") widths.add(value.split(" ")[2]);
      setAttribute.call(this, name, value);
    });
    mount(figure(spectra["13C"]), 420);
    expect([...widths]).toEqual(["420"]);
    expect(FakeResizeObserver.live.size).toBe(1);
  });

  it("draws once per report of the observer, at once, and not again for an unchanged width", () => {
    const commit = vi.fn();
    mount(createElement(Profiler, { id: "figure", onRender: commit }, figure(spectra["13C"])), 700);
    commit.mockClear();
    for (const [index, width] of [690, 640, 520, 300].entries()) {
      resize(width);
      expect(commit).toHaveBeenCalledTimes(index + 1);
      expectReadable(width);
    }
    resize(300);
    resize(300.4);
    expect(commit).toHaveBeenCalledTimes(4);
  });

  it("does not follow a scroll bar that its own height brings in and out, then draws at the width the box rests at", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mount(figure(spectra["13C"]), 700);
    const windowWidth = window.innerWidth;
    resize(685, windowWidth);
    expectReadable(685);
    for (let turn = 0; turn < 5; turn += 1) {
      resize(700, windowWidth);
      act(() => { vi.advanceTimersByTime(60); });
      expectReadable(685);
      resize(685, windowWidth);
      expectReadable(685);
    }
    // The bar has gone for good, as when only the window's height changed: the box rests at 700 px.
    resize(700, windowWidth);
    act(() => { vi.advanceTimersByTime(60); });
    expectReadable(685);
    act(() => { vi.advanceTimersByTime(80); });
    expectReadable(700);
    // The user's own change counts, to the very same width too.
    resize(685, windowWidth + 1);
    expectReadable(685);
    resize(700, windowWidth + 2);
    act(() => { vi.advanceTimersByTime(200); });
    expectReadable(700);
  });

  it("waits once for a box to rest at its former width, so a bar and a drawing cannot take turns for ever", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mount(figure(spectra["13C"]), 700);
    const windowWidth = window.innerWidth;
    resize(685, windowWidth);
    resize(700, windowWidth);
    act(() => { vi.advanceTimersByTime(200); });
    expectReadable(700);
    // The wider drawing brings the bar back: the narrower one holds, however long the box rests.
    resize(685, windowWidth);
    expectReadable(685);
    resize(700, windowWidth);
    act(() => { vi.advanceTimersByTime(500); });
    expectReadable(685);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting when the box moves on, and leaves no timer after unmount", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mount(figure(spectra["13C"]), 700);
    const windowWidth = window.innerWidth;
    resize(685, windowWidth);
    resize(700, windowWidth);
    expect(vi.getTimerCount()).toBe(1);
    resize(640, windowWidth);
    expect(vi.getTimerCount()).toBe(0);
    act(() => { vi.advanceTimersByTime(300); });
    expectReadable(640);
    resize(685, windowWidth);
    resize(640, windowWidth);
    resize(685, windowWidth);
    act(() => root!.unmount());
    root = undefined;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("watches an element as wide as each box and without height, never the box that its drawing changes", () => {
    mount(figure(spectra["13C"]), 420);
    const probes = all(".lf-spectrum-box > .lf-width-probe, .lf-structure-box > .lf-width-probe");
    expect(probes).toHaveLength(2);
    expect([...FakeResizeObserver.live][0].targets).toEqual(new Set(probes));
    for (const probe of probes) expect(probe.childNodes).toHaveLength(0);
    // What the observer reports about a probe is the width of its box.
    resize(300);
    expectReadable(300);
  });

  it("keeps the ppm range in view", () => {
    mount(figure(spectra["1H with couplings"]), 700);
    for (let step = 0; step < 5; step += 1) act(() => one<HTMLButtonElement>('[aria-label="Zoom in"]').click());
    const range = (): number[] => {
      // The axis runs over the plot; two ticks give its ppm at both ends.
      const [a, b] = all(".lf-tick").map((tick) => Number(tick.getAttribute("x1")));
      const [p, q] = all(".lf-tick-label").map((tick) => Number(tick.textContent));
      const [left, right] = ["x1", "x2"].map((key) => Number(one(".lf-axis").getAttribute(key)));
      return [left, right].map((x) => p + (q - p) * (x - a) / (b - a));
    };
    const before = range();
    for (const width of [300, 1300, 420]) {
      resize(width);
      range().forEach((ppm, index) => expect(ppm).toBeCloseTo(before[index], 6));
    }
    expect(button("Reset").disabled).toBe(false);
  });

  it.each([300, 420, 1300])("zooms at the pointer and pans with it at %s px", (width) => {
    mount(figure(spectra["1H with couplings"]), 700);
    resize(width);
    const svg = one<SVGSVGElement>(".lf-spectrum");
    const place = (id: string): number => {
      const hit = one(`[data-peak-id="${id}"] .lf-hit`);
      return Number(hit.getAttribute("x")) + Number(hit.getAttribute("width")) / 2;
    };
    const x = place("p1");
    for (let step = 0; step < 3; step += 1) {
      act(() => { svg.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, clientX: x, bubbles: true, cancelable: true })); });
    }
    expect(Math.abs(place("p1") - x)).toBeLessThan(0.5);
    let frame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frame = callback; return 1; });
    const from = place("p1");
    act(() => {
      svg.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 150 }));
      svg.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 160 }));
      svg.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 170 }));
    });
    act(() => frame!(0));
    expect(Math.abs(place("p1") - from - 20)).toBeLessThan(0.5);
    act(() => { one("[data-peak-id=p1]").dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(one('[data-atom-index="1"]').classList.contains("is-active")).toBe(true);
    act(() => one<SVGGElement>("[data-peak-id=p1]").focus());
    expect(one(".lf-curve.is-active")).not.toBeNull();
  });

  it("measures the boxes of Full size and then those of the panel again, and observes nothing after unmount", async () => {
    mount(createElement(StrictMode, null, figure(spectra["13C"])), 420);
    boxWidth = 1300;
    act(() => button("Full size").click());
    expect(one(".lf-modal .lf-spectrum")).not.toBeNull();
    expectReadable(1300);
    expect(FakeResizeObserver.live.size).toBe(1);
    expect([...FakeResizeObserver.live][0].targets).toEqual(new Set(all(".lf-modal .lf-width-probe")));
    expect(all(".lf-modal .lf-width-probe")).toHaveLength(2);
    resize(1000);
    expectReadable(1000);
    boxWidth = 420;
    await act(async () => button("Exit full size").click());
    expect(one(".lf-modal")).toBeNull();
    expectReadable(420);
    act(() => root!.unmount());
    root = undefined;
    expect(FakeResizeObserver.live.size).toBe(0);
  });

  it("lets a slow structure layout wait for the end of a resize, and forgets it on unmount", () => {
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 100));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const structure = drawing("CCCCCCCCCCCCCCCCCC");
    const bond = () => one(".lf-bond line").outerHTML;
    mount(figure(spectra["13C"], "primary", structure), 700);
    const before = bond();
    for (const width of [600, 500, 400]) {
      resize(width);
      act(() => { vi.advanceTimersByTime(60); });
      expect(one(".lf-spectrum").getAttribute("width")).toBe(String(width));
      expect(bond()).toBe(before);
    }
    act(() => { vi.advanceTimersByTime(120); });
    expect(bond()).not.toBe(before);
    expectReadable(400);
    const timers = vi.getTimerCount();
    resize(320);
    expect(vi.getTimerCount()).toBe(timers + 1);
    act(() => root!.unmount());
    root = undefined;
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timers);
  });
});

describe("the one text size of a report", () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../App.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim().replace(/\s+/g, " "), body }));

  it("is the same number in the stylesheet and in the code that measures text", () => {
    const declared = [...css.matchAll(/--plugin-report-text-size:\s*([^;]+);/g)].map(([, value]) => value);
    expect(declared).toEqual([`${REPORT_TEXT_SIZE_PX}px`]);
  });

  it("is the only one the report's rules name", () => {
    const report = rules.filter(({ selector }) => /\.(?:lf-|plugin-report|plugin-panel-content|plugin-panel-stale)/.test(selector) &&
      !selector.includes(".plugin-canvas-overlay"));
    expect(report.length).toBeGreaterThan(60);
    for (const { selector, body } of report) {
      const sizes = [...body.matchAll(/(?:^|[;\s])font(?:-size)?:\s*([^;]+)/g)].map(([, value]) => value.trim());
      expect(sizes.filter((value) => value !== "inherit" && value !== "var(--plugin-report-text-size)"), selector).toEqual([]);
    }
    const sets = (selector: string) => rules.some((rule) => rule.selector.split(", ").includes(selector) &&
      rule.body.includes("font-size: var(--plugin-report-text-size)"));
    // The panel's content, the figure (Full size is outside the panel), headings, captions, list boxes.
    for (const selector of [".plugin-panel-content", ".plugin-panel", ".lf-root", ".lf-select", ".plugin-report-section h4",
      ".plugin-report-caption", ".plugin-panel-stale"]) expect(sets(selector), selector).toBe(true);
  });

  it("leaves the canvas overlay's smaller text as it is", () => {
    const overlay = rules.find(({ selector }) => selector.startsWith(".plugin-canvas-overlay .plugin-report-section h4,"))!;
    expect(overlay.body).toContain("font-size: 11px");
    for (const part of ["caption", "composer-label", "composer-select > span", "composer-counter", "composer-hint", "composer-error"]) {
      expect(overlay.selector.split(", ")).toContain(`.plugin-canvas-overlay .plugin-report-${part}`);
    }
  });

  it("never scales a drawing", () => {
    for (const { selector, body } of rules.filter((rule) => /\.lf-(?:spectrum|structure)(?![-\w])/.test(rule.selector))) {
      expect(body, selector).not.toMatch(/(?:^|[\s;-])(?:width|height|transform|zoom|aspect-ratio):/);
    }
    // The boxes are as wide as the window lets them, whatever they contain.
    expect(rules.find(({ selector }) => selector === ".lf-spectrum-box, .lf-structure-box")!.body).toContain("min-width: 0");
  });

  it("keeps the place of the scroll bar, and watches a probe that cannot change size", () => {
    const declared = (selector: string): string => rules.filter((rule) => rule.selector === selector).map((rule) => rule.body).join(" ");
    for (const selector of [".plugin-panel-content:has(.lf-root)", ".lf-modal"]) {
      expect(declared(selector), selector).toContain("scrollbar-gutter: stable");
      // A browser without the gutter keeps the bar's place by always showing the bar.
      expect(declared(selector), selector).toContain("overflow-y: scroll");
    }
    expect(css).toMatch(/@supports not \(scrollbar-gutter: stable\)/);
    expect(declared(".lf-width-probe")).toMatch(/position: absolute[\s\S]*height: 0/);
    expect(declared(".lf-spectrum-box, .lf-structure-box")).toContain("position: relative");
  });

  it("lets what is under the toolbar wrap or shrink in a window of 300 px", () => {
    const declared = (selector: string): string => rules.filter((rule) => rule.selector === selector).map((rule) => rule.body).join(" ");
    expect(declared(".lf-meta > *")).toMatch(/min-width: 0[\s\S]*max-width: 100%[\s\S]*overflow-wrap: anywhere/);
    expect(declared(".lf-toolbar > *")).toContain("min-width: 0");
    expect(declared(".lf-select")).toMatch(/min-width: 0[\s\S]*max-width: 100%/);
    expect(declared(".plugin-report-text p")).toContain("overflow-wrap: anywhere");
  });

  it("reaches the report through its renderer", () => {
    mount(createElement(PluginReportRenderer, { report: { title: "NMR", sections: [
      { kind: "linkedFigure", title: "Predicted", spectrum: spectra["13C"], structure: aspirin, caption: "Caption" }
    ] } }), 360);
    expectReadable(360);
    expect(one(".plugin-report .lf-root")).not.toBeNull();
  });
});
