// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";
import { exportSvgToPdf } from "@chemdraft/export-engine/pdf";
import { extractPdfTextRuns, sfntName } from "../../../../../packages/export-engine/src/pdf.testUtils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { drawNmrSpectrumAtExportSize, drawSpectrumForExport } from "../LinkedFigureSpectrum";
import { butanolFigure } from "../nmrLookFixtures";
import { spectrumPeaksForMode, spectrumToPdf, standaloneSpectrumSvg } from "../spectrumExport";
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

describe("the new style in a real PDF", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  });
  const text = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);
  const mediaBox = (pdf: string) => /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(pdf)!.slice(1).map(Number) as [number, number];

  /** Estimated peaks too many for the strip, so that the picture also holds the list of those without a label. */
  const crowded = () => {
    const peaks = spectrumPeaksForMode(Array.from({ length: 260 }, (_, index) => ({
      id: `c${index}`, ppm: 5 + ((index * 37) % 190) + index * 0.0137, intensity: 1, atomIndices: [0], label: "", estimated: true
    })).map((peak) => ({ ...peak, label: peak.ppm.toFixed(2) })), "primary");
    return standaloneSpectrumSvg(drawNmrSpectrumAtExportSize({
      nucleus: "13C", peaks, view: { min: 0, max: 200 }, reversed: true, observeMHz: 75.43, alternativeSuffix: "", note: "", activePeakIds: new Set()
    }), "HOSE lookup", "GNN");
  };

  it.each([
    ["with every label", () => fileOf("both", ["p4"]).markup],
    ["with the estimates it leaves out named", crowded]
  ])("is made of the picture, %s, at the page size of the picture", async (_, make) => {
    const markup = make();
    expect(sanitizeSpectrumSvg(markup)).toBe(markup);
    const svg = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
    const [width, height] = [Number(svg.getAttribute("width")), Number(svg.getAttribute("height"))];
    expect(Number(svg.getAttribute("viewBox")!.split(" ")[1])).toBeLessThan(0);
    const pdf = text(await spectrumToPdf(markup));
    expect(pdf.startsWith("%PDF-")).toBe(true);
    // A point is 3/4 of a CSS pixel.
    const [pageWidth, pageHeight] = mediaBox(pdf);
    expect(pageWidth).toBeCloseTo(width * 0.75, 1);
    expect(pageHeight).toBeCloseTo(height * 0.75, 1);
    expect(pdf).not.toContain("/URI");
    expect(pdf).not.toContain("/JavaScript");
  });

  /** The style of the face (embedded or standard) behind each shown text of an uncompressed PDF, with the text itself. */
  const drawnFaces = (bytes: Uint8Array) => {
    const pdf = Buffer.from(bytes).toString("latin1");
    const objects = new Map([...pdf.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map((match) => [match[1]!, match[2]!]));
    const reference = (object: string | undefined, key: string) => new RegExp(`/${key} \\[?(\\d+) 0 R`).exec(object ?? "")?.[1];
    const resources = new Map([...pdf.matchAll(/\/(F\d+) (\d+) 0 R/g)].map((match) => [match[1]!, match[2]!]));
    const styleOf = (resource: string): string => {
      const type0 = objects.get(resource);
      const cid = objects.get(reference(type0, "DescendantFonts") ?? "");
      const file = objects.get(reference(objects.get(reference(cid, "FontDescriptor") ?? ""), "FontFile2") ?? "");
      if (file) {
        const start = file.indexOf("stream\n") + 7;
        return sfntName(Buffer.from(file.slice(start, start + Number(/\/Length (\d+)/.exec(file)![1])), "latin1"), 2);
      }
      // A standard font names its style in the base font: Helvetica, Helvetica-Bold, Helvetica-Oblique.
      const base = /\/BaseFont \/(\S+)/.exec(type0 ?? "")?.[1] ?? "";
      return /Bold/.test(base) ? "Bold" : /Oblique|Italic/.test(base) ? "Italic" : "Regular";
    };
    const styles: string[] = [];
    let current = "";
    for (const token of pdf.matchAll(/\/(F\d+)\s+[\d.]+\s+Tf|<[\da-f]+>\s*Tj|\((?:\\.|[^\\)])*\)\s*Tj/gi)) {
      if (token[1]) current = styleOf(resources.get(token[1])!);
      else styles.push(current);
    }
    const texts = extractPdfTextRuns(bytes);
    expect(styles).toHaveLength(texts.length);
    return texts.map((run, index) => ({ run, style: styles[index]! }));
  };

  // The comparison numbers carry the sign ₕ, so an embedded bold face is loaded for them. The text around them has no
  // weight of its own and has to stay regular, whichever face was loaded last. When only the bold numbers need an
  // embedded font (the estimated peaks have no second value), the bold face is the only and so the last one loaded.
  const pictureWith = (alternativesOfEstimates: boolean) => {
    const peaks = spectrum.peaks.map((peak) => alternativesOfEstimates || !peak.estimated ? peak : { ...peak, alternativePpm: undefined });
    return standaloneSpectrumSvg(drawNmrSpectrumAtExportSize({ ...props("both", ["p4"]), peaks: spectrumPeaksForMode(peaks, "both") }),
      "HOSE lookup", "GNN", peaks);
  };
  it.each([[true], [false]] as const)("draws the numbers bold and every other text regular, with second values of the estimates: %s", async (withEstimates) => {
    const { bytes } = await exportSvgToPdf(pictureWith(withEstimates), { outputWidth: 680, outputHeight: 240, compress: false });
    const drawn = drawnFaces(bytes);
    const numbers = drawn.filter(({ run }) => /^\d+\.\d+ₕ?$/.test(run));
    expect(numbers.length).toBeGreaterThan(5);
    expect(numbers.some(({ run }) => run.endsWith("ₕ"))).toBe(true);
    expect(numbers.filter(({ style }) => style !== "Bold")).toEqual([]);
    const others = drawn.filter((entry) => !numbers.includes(entry));
    expect(others.map(({ run }) => run)).toEqual(expect.arrayContaining([" est.", "1", "5", "ppm", expect.stringMatching(/^Height = /), "GNN = non-estimated primary peaks only"]));
    expect(others.filter(({ style }) => style !== "Regular")).toEqual([]);
  });

  it("turns the labels, carries tspans of other fills, and places a viewBox that starts above zero", async () => {
    const markup = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 -20 200 120">',
      '<rect x="0" y="-20" width="200" height="120" fill="#ffffff"/>',
      '<text transform="translate(60 90) rotate(-90)" x="0" y="5" text-anchor="start" fill="#ff0000"><tspan fill="#ff0000">4.2</tspan><tspan fill="#0000ff"> est.</tspan></text>',
      "</svg>"
    ].join("");
    const { bytes } = await exportSvgToPdf(markup, { outputWidth: 200, outputHeight: 120, compress: false });
    const pdf = text(bytes);
    expect(mediaBox(pdf)).toEqual([150, 90]);
    // The viewBox's start is a move of the drawing down by 20 units, at 3/4 scale.
    expect(pdf).toMatch(/0\.75 0\. 0\. 0\.75 0\. 15\. cm/);
    // A text turned a quarter has a matrix with no run across and a full one up the page.
    expect(pdf).toMatch(/\n0\. -0\.75 -0\.75 -0\. [\d.]+ [\d.]+ Tm\n/);
    // Both runs are drawn, in their own fills.
    expect(pdf).toMatch(/\(4\.2\) Tj/);
    expect(pdf).toMatch(/1\.? 0\.? 0\.? rg|1 0 0 rg/);
    expect(pdf).toMatch(/0\.? 0\.? 1\.? rg|0 0 1 rg/);
  });

  it("keeps the highlighted curve of a hovered peak and no other change", () => {
    const calm = fileOf("primary").svg, hovered = fileOf("primary", ["p4"]).svg;
    expect(calm.querySelectorAll(".lf-curve.is-active")).toHaveLength(0);
    expect(hovered.querySelectorAll(".lf-curve.is-active")).toHaveLength(1);
    // The old look draws the same one curve for the same hover.
    const old = new DOMParser().parseFromString(standaloneSpectrumSvg(drawSpectrumForExport(props("primary", ["p4"])), "HOSE lookup", "GNN", spectrum.peaks), "image/svg+xml");
    expect(old.querySelectorAll(".lf-curve.is-active")).toHaveLength(1);
    expect(hovered.querySelector(".lf-curve.is-active")!.getAttribute("d")).not.toBe("");
  });
});
