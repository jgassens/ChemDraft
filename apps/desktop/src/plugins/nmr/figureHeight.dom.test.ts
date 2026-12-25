// @vitest-environment jsdom

import type { PluginPanelReport } from "@chemdraft/plugin-api";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { butanolFigure, carbonFigure, structureOf } from "../nmrLookFixtures";
import { nmrSpectrumGeometry } from "../nmrSpectrumGeometry";
import { cssRules, ReportPage } from "./reportPage";
import { spectrumRoom } from "./useFigureParts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../window-manager/tauriEvents", () => ({ listenCurrentWindowEvent: vi.fn(async () => () => undefined) }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let page: ReportPage;
beforeEach(() => { page = new ReportPage(); });
afterEach(() => page.close());

const spectrumHeight = () => Number(page.find(".nmr-spectrum")!.getAttribute("height"));
const structureHeight = () => Number(page.find(".lf-structure")!.getAttribute("height"));
const report = (smiles: string, ppms: readonly number[]): PluginPanelReport => ({ title: "NMR Prediction", sections: [carbonFigure(ppms, smiles)] } as PluginPanelReport);
/** A chain across a ring: wide, its drawing stands upright and is tall. */
const TALL = "CCCCCCCCCCCCCCCCCCCCCCCC";
const tallReport = () => report(TALL, structureOf(TALL).atoms.map((_, index) => 14 + index));
const small = () => report("CC(O)CC", [23.27, 68.85, 32, 9.73]);
const PARTS = { ".nmr-top": 70, ".nmr-under": 52, ".nmr-key": 40 };

describe("the spectrum beside its structure", () => {
  it("grows to the height of the structure beside it and stays through hovering", () => {
    page.width = 700;
    // Without heights to measure nothing is known to be taller.
    page.heights = { ".nmr-under": 10000 };
    page.show(tallReport());
    const usual = spectrumHeight();
    page.heights = PARTS;
    page.resized();
    const side = structureHeight() + 6 + 40;
    expect(side - 52).toBeGreaterThan(usual);
    expect(spectrumHeight()).toBe(side - 52);
    // Nothing the spectrum does to its own height changes anything again.
    const before = page.find(".nmr-figure")!.outerHTML;
    page.resized();
    page.resized();
    expect(page.find(".nmr-figure")!.outerHTML).toBe(before);
    for (const selector of ['g.lf-atom[data-atom-index="3"]', 'g.lf-peak[data-peak-id="c3"]']) {
      act(() => { page.find(selector)!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
      expect(page.find(".is-active")).not.toBeNull();
      expect(spectrumHeight()).toBe(side - 52);
    }
    const wideHeight = spectrumHeight();
    page.width = 380;
    page.resized();
    expect(spectrumHeight()).toBeLessThan(wideHeight);
    page.width = 700;
    page.resized();
    expect(spectrumHeight()).toBe(wideHeight);
  });

  it("keeps its usual height beside a small structure, and in the narrow layout", () => {
    page.heights = { ".nmr-under": 10000 };
    for (const [width, shown] of [[700, small()], [380, tallReport()]] as const) {
      page.width = width;
      page.heights = { ".nmr-under": 10000 };
      page.show(shown);
      page.resized();
      const usual = spectrumHeight();
      page.heights = PARTS;
      page.resized();
      if (width === 380) expect(spectrumHeight()).toBe(usual);
      else expect(spectrumHeight()).toBe(Math.max(usual, structureHeight() + 46 - 52));
    }
  });

  it("has the bar directly below it", () => {
    page.show(small());
    expect(page.find(".nmr-spectrum-box")!.nextElementSibling!.className).toBe("nmr-under");
    expect(page.find(".nmr-under")!.firstElementChild!.className).toBe("nmr-bar");
    // The column is as tall as what it holds, so the bar does not sink to the bottom beside a tall structure.
    expect(cssRules(".nmr-plot")[0]).toContain("align-self: start");
  });
});

describe("the lines about the traces and the ranges", () => {
  it("come after the bar, in the panel and in Full size", () => {
    page.show({ title: "NMR Prediction", sections: [butanolFigure({ alternatives: true })] } as PluginPanelReport);
    page.choose("Values", "both");
    const under = () => [...page.find(".nmr-under")!.children].map((child) => child.className);
    const expected = ["nmr-bar", "nmr-compare-note", "nmr-compare-note nmr-ranges"];
    expect(under()).toEqual(expected);
    Object.assign(page, { width: 1333, screen: 900, heights: PARTS });
    page.press("Full size");
    expect(under()).toEqual(expected);
    // The last line keeps its own room above the box's edge.
    expect(cssRules(".nmr-compare-note")[0]).toContain("margin: 0 0 var(--cd-space-4)");
  });
});

describe("Full size", () => {
  it.each([[1333, 900], [1333, 700], [900, 1100]])("fills a screen of %s by %s px, the bar directly below the spectrum", (width, screen) => {
    page.show(small());
    Object.assign(page, { width, screen, heights: PARTS });
    page.press("Full size");
    expect(page.find(".nmr-figure")!.getAttribute("data-wide")).toBe("true");
    // Menu and line, spectrum, bar: together the whole height.
    expect(70 + spectrumHeight() + 52).toBe(screen);
    page.screen = screen + 100;
    page.resized();
    expect(70 + spectrumHeight() + 52).toBe(screen + 100);
  });

  it("keeps the buttons on screen beside a tall structure instead of growing to its height", () => {
    page.show(tallReport());
    Object.assign(page, { width: 1333, screen: 700, heights: PARTS });
    page.press("Full size");
    expect(page.find(".nmr-figure")!.getAttribute("data-wide")).toBe("true");
    expect(70 + spectrumHeight() + 52).toBe(700);
    expect(page.find(".nmr-under")!.getBoundingClientRect().bottom).toBeLessThanOrEqual(700);
  });

  it("leaves the structure its room below the spectrum where the screen is narrow", () => {
    page.show(small());
    Object.assign(page, { width: 420, screen: 1100, heights: PARTS });
    page.press("Full size");
    expect(page.find(".nmr-figure")!.getAttribute("data-wide")).toBe("false");
    expect(70 + spectrumHeight() + 52 + structureHeight() + 6 + 40).toBe(1100);
  });

  it("never draws the spectrum lower than usual", () => {
    page.show(small());
    page.resized();
    const usual = spectrumHeight();
    Object.assign(page, { screen: 200, heights: PARTS });
    page.press("Full size");
    expect(spectrumHeight()).toBe(usual);
  });

  it("has a figure as tall as the view, whose body takes the rest", () => {
    expect(cssRules(".lf-modal > .lf-root")[0]).toContain("min-height: 100%");
    expect(cssRules(".lf-modal .nmr-figure")[0]).toMatch(/display: flex;\s+flex-direction: column;\s+gap: 0;/);
    expect(cssRules(".nmr-body")[0]).toContain("flex: 1 0 auto");
  });
});

it("the room for the spectrum follows from the parts around it alone", () => {
  const parts = { top: 70, under: 52, key: 40, screen: undefined };
  expect(spectrumRoom(undefined, true, 300)).toBeUndefined();
  expect(spectrumRoom(parts, false, 300)).toBeUndefined();
  expect(spectrumRoom(parts, true, undefined)).toBeUndefined();
  expect(spectrumRoom(parts, true, 300)).toEqual({ beside: 294 });
  expect(spectrumRoom({ ...parts, screen: 900 }, true, 300)).toEqual({ beside: 294, screen: 778 });
  expect(spectrumRoom({ ...parts, screen: 900 }, true, 300, false)).toEqual({ screen: 778 });
  expect(spectrumRoom({ ...parts, screen: 900 }, false, 300)).toEqual({ screen: 432 });
  // The room beside the page's own padding of the structure's box is what App.css gives it.
  expect(cssRules(".nmr-structure-box")[0]).toContain("padding: var(--cd-space-3)");
  expect(nmrSpectrumGeometry(400).nmr!.room).toBeUndefined();
});
