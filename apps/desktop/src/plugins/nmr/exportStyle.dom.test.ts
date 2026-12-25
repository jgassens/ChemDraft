// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";
import { describe, expect, it } from "vitest";

import { drawNmrSpectrumAtExportSize, drawSpectrumForExport } from "../LinkedFigureSpectrum";
import { butanolFigure } from "../nmrLookFixtures";
import { spectrumPeaksForMode, standaloneSpectrumSvg } from "../spectrumExport";
import { sanitizeSpectrumSvg, STANDALONE_NMR_SPECTRUM_STYLE, STANDALONE_SPECTRUM_STYLE } from "../spectrumSvgSanitizer";

const { spectrum } = butanolFigure({ alternatives: true }) as unknown as { spectrum: PluginLinkedFigureSpectrum };
const props = (mode: "primary" | "both", active: string[] = []) => ({
  nucleus: "1H", peaks: spectrumPeaksForMode(spectrum.peaks, mode), view: { min: 0, max: 5 }, reversed: true, observeMHz: 300,
  alternativeSuffix: "ₕ", note: "", activePeakIds: new Set(active)
});
const fileOf = (mode: "primary" | "both", active?: string[]) => {
  const markup = standaloneSpectrumSvg(drawNmrSpectrumAtExportSize(props(mode, active)), "HOSE lookup", "GNN", spectrum.peaks);
  return { markup, svg: new DOMParser().parseFromString(markup, "image/svg+xml").documentElement };
};
const ruleOf = (selector: string): string | undefined =>
  STANDALONE_NMR_SPECTRUM_STYLE.split("}").find((rule) => rule.split("{")[0]!.split(",").includes(selector))?.split("{")[1];

describe("the new style as a file of its own", () => {
  it.each(["primary", "both"] as const)("carries a color for everything it draws and lets the drawing place every text (%s)", (mode) => {
    const { markup, svg } = fileOf(mode, ["p4"]);
    expect(svg.querySelector("style")!.textContent).toBe(STANDALONE_NMR_SPECTRUM_STYLE);
    // Without a rule, SVG fills in black.
    for (const element of svg.querySelectorAll("text, tspan, path, polyline, line, rect")) {
      const named = [...element.classList].some((name) => /fill|stroke/.test(ruleOf(`.${name}`) ?? ""));
      const own = element.hasAttribute("fill") || (element.tagName === "tspan" && /fill/.test(ruleOf(".nmr-strip-label")!));
      expect(named || own, element.outerHTML.slice(0, 120)).toBe(true);
    }
    expect(STANDALONE_NMR_SPECTRUM_STYLE).not.toMatch(/text-anchor|baseline/);
    for (const label of svg.querySelectorAll(".nmr-strip-label")) {
      expect(label.getAttribute("text-anchor")).toBe("start");
      expect(label.getAttribute("transform")).toMatch(/^translate\([\d.]+ [\d.]+\) rotate\(-90\)$/);
    }
    expect(svg.querySelector(".nmr-ppm")!.getAttribute("text-anchor")).toBe("end");
    // It passes the same gate as every picture on its way to the clipboard and to a file.
    expect(sanitizeSpectrumSvg(markup)).toBe(markup);
    expect(markup).not.toContain("data-strip");
  });

  it("has the colors App.css has for the page", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../App.css"), "utf8");
    const color = (name: string) => new RegExp(`--cd-${name}: (#[0-9a-f]{6});`).exec(css)![1]!;
    for (const [selector, name] of [
      [".lf-axis", "border-strong"], [".nmr-grid", "border-subtle"], [".nmr-ppm", "text-secondary"], [".nmr-curve-fill", "accent"], [".lf-curve", "accent"],
      [".lf-curve.is-active", "accent-strong"], [".nmr-strip-label", "accent-text"], [".nmr-strip-est", "text-muted"], [".nmr-omitted-note", "text-muted"]
    ] as const) expect(ruleOf(selector), selector).toContain(color(name));
  });

  it.each(["primary", "both"] as const)("has its note above the labels, in a band of its own (%s)", (mode) => {
    const { svg } = fileOf(mode);
    const drawing = drawNmrSpectrumAtExportSize(props(mode)).getAttribute("viewBox")!.split(" ").map(Number);
    const [left, top, width, height] = svg.getAttribute("viewBox")!.split(" ").map(Number) as [number, number, number, number];
    const notes = [...svg.querySelectorAll(".lf-spectrum-note")].map((note) => Number(note.getAttribute("y")));
    expect(notes).toHaveLength(2);
    expect([left, width, top + height]).toEqual([0, 680, drawing[3]]);
    expect(Number(svg.getAttribute("height"))).toBe(height);
    expect(notes[0]!).toBeGreaterThanOrEqual(top + 9);
    // The drawing itself starts at 0, and its labels under that.
    expect(notes.at(-1)!).toBeLessThanOrEqual(-3);
  });

  it("leaves the style of today's pictures alone", () => {
    const markup = standaloneSpectrumSvg(drawSpectrumForExport(props("primary")), "HOSE lookup", "GNN", spectrum.peaks);
    expect(markup).toContain(`<style>${STANDALONE_SPECTRUM_STYLE}</style>`);
    expect(markup).not.toContain("nmr-");
  });

  it.each([
    '<text transform="translate(1 2) rotate(-90) scale(9)">x</text>', '<text transform="matrix(1 0 0 1 0 0)">x</text>', '<text transform="translate(1e999 2) rotate(-90)">x</text>',
    '<polyline points="1,2 url(#x)"/>', '<polyline stroke="url(#x)" points="1,2"/>', '<tspan style="font-size: 13px">x</tspan>', '<rect fill="none"/>'
  ])("opens the gate for nothing else (%#)", (body) => {
    expect(() => sanitizeSpectrumSvg(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`)).toThrow("Invalid spectrum SVG");
  });
});
