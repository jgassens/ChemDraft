// @vitest-environment jsdom

import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";
import { exportSvgToPdf } from "@chemdraft/export-engine/pdf";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LinkedFigureView } from "./LinkedFigureView";
import { copySpectrumToClipboard, spectrumToPdf } from "./spectrumExport";
import {
  MAX_SPECTRUM_SVG_BYTES,
  MAX_SPECTRUM_SVG_DEPTH,
  MAX_SPECTRUM_SVG_NODES,
  sanitizeSpectrumSvg,
  STANDALONE_NMR_SPECTRUM_STYLE
} from "./spectrumSvgSanitizer";

vi.mock("./spectrumExport", async (importOriginal) => ({
  ...await importOriginal<typeof import("./spectrumExport")>(), copySpectrumToClipboard: vi.fn(async () => "none")
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`;

describe("spectrum SVG sanitizer", () => {
  it.each([
    { nucleus: "13C", max: 200, shifts: [140.85, 137.56, 127.34, 126.89, 45.12, 45.01] },
    { nucleus: "1H", max: 8, shifts: [7.30, 7.30, 7.25, 2.61, 1.21] }
  ])("preserves the real $nucleus DOM figure byte for byte, including comparison and active traces", ({ nucleus, max, shifts }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const spectrum: PluginLinkedFigureSpectrum = {
      nucleus, domain: { min: 0, max }, reversed: true,
      comparison: { primaryLabel: "HOSE", alternativeLabel: "increment", alternativeMarker: "ᵢ" },
      peaks: shifts.map((ppm, index) => ({
        id: `p${index}`, ppm, intensity: index + 1, label: ppm.toFixed(2), atomIndices: [index],
        estimated: index === 0, alternativePpm: index === 1 ? ppm + 0.2 : undefined,
        couplings: [{ jHz: 7, partnerCount: 1 }]
      }))
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => root.render(createElement(LinkedFigureView, { spectrum })));
      // The copied figure is a drawing of its own, not the one on the screen.
      const copied = (): string => {
        act(() => [...container.querySelectorAll("button")].find((button) => button.textContent === "Copy")!.click());
        return vi.mocked(copySpectrumToClipboard).mock.calls.at(-1)![0];
      };
      const primary = copied();
      expect(new DOMParser().parseFromString(primary, "image/svg+xml").querySelector("parsererror")?.textContent).toBeUndefined();
      expect(sanitizeSpectrumSvg(primary)).toBe(primary);
      const comparison = [...container.querySelectorAll("select")].find((select) => [...select.options].some((option) => option.value === "both"))!;
      act(() => { comparison.value = "both"; comparison.dispatchEvent(new Event("change", { bubbles: true })); });
      act(() => container.querySelector("[data-peak-id]")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
      const both = copied();
      expect(both).toContain("is-alternative");
      expect(both).toContain('class="lf-curve is-active"');
      expect(both).toContain("lf-label-leader");
      expect(both).toContain("font-size: 13px");
      expect(sanitizeSpectrumSvg(both)).toBe(both);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("preserves escaped literal labels without interpreting them as markup", () => {
    const markup = svg('<text x="1" y="2">A &amp; B &lt;script&gt; &#956;</text>');
    expect(sanitizeSpectrumSvg(markup)).toBe(markup);
  });

  it.each([
    '<script>alert(1)</script>', '<foreignObject><div/></foreignObject>',
    '<image href="https://attacker.invalid/x"/>', '<image href="data:image/svg+xml;base64,PHN2Zy8+"/>',
    '<a href="https://attacker.invalid"><text>link</text></a>', '<a href="#local"/>',
    '<use href="#local"/>', '<path onload="alert(1)" d="M0 0L1 1"/>',
    '<path href="https://attacker.invalid"/>', '<path xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#x"/>',
    '<rect fill="url(https://attacker.invalid/x)"/>', '<rect fill="url(#local)"/>',
    '<text style="font-size: 13px; background:url(https://attacker.invalid/x)">x</text>',
    '<style>@import "https://attacker.invalid/x";</style>',
    '<style>@\\69mport "https://attacker.invalid/x";</style>',
    '<style>.lf-curve{fill:u\\72l(https://attacker.invalid/x)}</style>',
    '<svg/>', '<text xmlns="http://www.w3.org/1999/xhtml">x</text>',
    '<path d="M0 0L1e999 1"/>', '<rect width="Infinity"/>',
    '<path unknown="x"/>', '<constructor/>', '<g xml:base="https://attacker.invalid"/>',
    '<!-- hidden -->', '<![CDATA[<script/>]]>'
  ])("refuses active, foreign or unrecognized figure markup (%#)", (body) => {
    expect(() => sanitizeSpectrumSvg(svg(body))).toThrow("Invalid spectrum SVG");
  });

  it.each([
    '<!DOCTYPE svg [<!ENTITY payload SYSTEM "https://attacker.invalid/x">]><svg>&payload;</svg>',
    '<?xml-stylesheet href="https://attacker.invalid/x"?><svg/>',
    '<svg><text>&payload;</text></svg>', '<svg><g></svg>', '<html/>'
  ])("refuses entity declarations, processing instructions and malformed XML (%#)", (markup) => {
    expect(() => sanitizeSpectrumSvg(markup)).toThrow("Invalid spectrum SVG");
  });

  it.each([
    () => svg("界".repeat(Math.floor(MAX_SPECTRUM_SVG_BYTES / 3))),
    () => svg("<g/>".repeat(MAX_SPECTRUM_SVG_NODES)),
    () => svg("<g>".repeat(MAX_SPECTRUM_SVG_DEPTH) + "</g>".repeat(MAX_SPECTRUM_SVG_DEPTH))
  ])("applies byte, node and depth budgets before parsing (%#)", (markup) => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    expect(() => sanitizeSpectrumSvg(markup())).toThrow("Invalid spectrum SVG");
    expect(parse).not.toHaveBeenCalled();
  });

  it("preserves a synthetic upper-use spectrum with 900 peaks, long paths and 6 nesting levels", () => {
    const path = "M0 0L1 1".repeat(50_000); // 350 KB: far beyond one 2,720-sample trace.
    const contents = '<g>'.repeat(6) + Array.from({ length: 900 }, (_, i) =>
      '<g class="lf-peak" data-peak-id="p' + i + '"><line x1="1" y1="1" x2="1" y2="240"/><text x="1" y="1">Synthetic</text></g>').join("")
      + '<path class="lf-curve" d="' + path + '"/>'.repeat(1)
      + '</g>'.repeat(6);
    const markup = svg(contents);
    expect(sanitizeSpectrumSvg(markup)).toBe(markup);
  }, 10_000);

  it("preserves 5 MiB of label text and paths unchanged", () => {
    const markup = svg('<text>' + 'x'.repeat(5 * 1024 * 1024) + '</text><path d="M-1000000 1000000L0 0"/>');
    expect(sanitizeSpectrumSvg(markup)).toBe(markup);
  }, 10_000);

  it("bounds path data independently of the document size", () => {
    expect(() => sanitizeSpectrumSvg(svg(`<path d="${"M0 0L1 1".repeat(2_500_000)}"/>`))).toThrow("Invalid spectrum SVG");
  });
});

describe("shared SVG-to-PDF boundary", () => {
  it.each([
    '<image href="https://attacker.invalid/x"/>',
    '<image xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="//attacker.invalid/x"/>',
    '<a href="https://attacker.invalid"><text>link</text></a>',
    '<rect fill="url(https://attacker.invalid/x)"/>',
    '<style>@import "https://attacker.invalid/x";</style>',
    '<style>@\\69mport "https://attacker.invalid/x";</style>',
    '<rect style="fill:u\\72l(https://attacker.invalid/x)"/>',
    '<script/>', '<foreignObject/>', '<g onload="alert(1)"/>',
    '<g xml:base="https://attacker.invalid"/>', '<use href="#loop" id="loop"/>'
  ])("refuses external fetches and active content before conversion (%#)", async (body) => {
    const request = vi.spyOn(XMLHttpRequest.prototype, "open");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(exportSvgToPdf(svg(body), { outputWidth: 680, outputHeight: 240 })).rejects.toThrow("Cannot export PDF");
    expect(request).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    () => svg("界".repeat(86 * 1024 * 1024)),
    () => svg("<g/>".repeat(1_000_001)),
    () => svg("<g>".repeat(257) + "</g>".repeat(257)),
    () => '<!DOCTYPE svg [<!ENTITY x SYSTEM "https://attacker.invalid">]><svg/>',
    () => svg('<![CDATA[</g></g></g>]]>' + "<g>".repeat(257) + "</g>".repeat(257))
  ])("bounds arbitrary SVG and rejects entities before parsing (%#)", async (markup) => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    await expect(exportSvgToPdf(markup(), { outputWidth: 680, outputHeight: 240 })).rejects.toThrow("Cannot export PDF");
    expect(parse).not.toHaveBeenCalled();
  });

  it("keeps self-contained vector PDF output and fragment paints", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const markup = svg('<defs><linearGradient id="paint"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient></defs><rect width="10" height="10" fill="url(#paint)" style="font-family: &quot;@MS Gothic&quot;"/><path d="M10 20 L100 20" stroke="black"/>');
    const { bytes } = await exportSvgToPdf(markup, { outputWidth: 192, outputHeight: 96, compress: false });
    const pdf = new TextDecoder("latin1").decode(bytes);
    expect(pdf.startsWith("%PDF-")).toBe(true);
    expect(pdf).toMatch(/\/MediaBox \[0 0 144(?:\.0*)? 72(?:\.0*)?\]/);
    expect(pdf).not.toContain("/URI");
    expect(pdf).not.toContain("/Subtype /Image");
  });

  it("converts the real standalone spectrum to a host-generated PDF", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const originalBBox = Object.getOwnPropertyDescriptor(SVGElement.prototype, "getBBox");
    Object.defineProperty(SVGElement.prototype, "getBBox", {
      configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 })
    });
    const spectrum: PluginLinkedFigureSpectrum = {
      nucleus: "13C", domain: { min: 0, max: 200 }, reversed: true,
      peaks: [{ id: "p1", ppm: 127.34, intensity: 2, atomIndices: [0] }]
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() => root.render(createElement(LinkedFigureView, { spectrum })));
      act(() => [...container.querySelectorAll("button")].find((button) => button.textContent === "Copy")!.click());
      const markup = vi.mocked(copySpectrumToClipboard).mock.calls.at(-1)![0];
      const pdf = new TextDecoder("latin1").decode(await spectrumToPdf(markup));
      expect(pdf.startsWith("%PDF-")).toBe(true);
      expect(pdf).not.toContain("/URI");
      expect(pdf).not.toContain("/JavaScript");
      expect(pdf).not.toContain("/Subtype /Image");
    } finally {
      act(() => root.unmount());
      if (originalBBox) Object.defineProperty(SVGElement.prototype, "getBBox", originalBBox);
      else Reflect.deleteProperty(SVGElement.prototype, "getBBox");
    }
  });

  describe("the bold of a shift number", () => {
    // A comparison value ends in "ₕ", which a PDF draws with an embedded font; its bold comes from the attribute.
    const label = (number: string) => svg(`<style>${STANDALONE_NMR_SPECTRUM_STYLE}</style><text class="lf-peak-label nmr-strip-label" transform="translate(40 60) rotate(-90)" x="0" y="4" style="font-size:11px" text-anchor="start">${number}<tspan class="nmr-strip-rest"> x</tspan></text>`);
    const bold = '<tspan class="nmr-strip-number" font-weight="700">3.82ₕ</tspan>';
    const classOnly = '<tspan class="nmr-strip-number">3.82ₕ</tspan>';

    it("passes exactly 700 on a tspan and nothing wider", () => {
      expect(sanitizeSpectrumSvg(label(bold))).toBe(label(bold));
      for (const value of ["bold", "600", "800", "400", "700 ", ""]) {
        expect(() => sanitizeSpectrumSvg(label(`<tspan class="nmr-strip-number" font-weight="${value}">3.82</tspan>`)), value).toThrow("Invalid spectrum SVG");
      }
      expect(() => sanitizeSpectrumSvg(svg('<text font-weight="700" x="0" y="0">3</text>'))).toThrow("Invalid spectrum SVG");
      expect(() => sanitizeSpectrumSvg(svg('<g font-weight="700"/>'))).toThrow("Invalid spectrum SVG");
    });

    it("stays bold in the PDF, which the class alone does not do", async () => {
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
      const originalBBox = Object.getOwnPropertyDescriptor(SVGElement.prototype, "getBBox");
      Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 80, height: 16 }) });
      try {
        // The faces a PDF embeds, told apart by their bounding boxes: the regular face and the bold face differ in them.
        const embeddedFaces = async (number: string) => {
          const markup = label(number).replace("<svg ", '<svg viewBox="0 0 100 100" width="100" height="100" ');
          const pdf = new TextDecoder("latin1").decode(await spectrumToPdf(markup));
          return new Set([...pdf.matchAll(/\/FontName \/ChemDraftNotoSans\s+\/FontFile2 \d+ 0 R\s+\/FontBBox (\[[^\]]*\])/g)].map((match) => match[1]!));
        };
        const regular = await embeddedFaces(classOnly);
        const withAttribute = await embeddedFaces(bold);
        expect(regular.size).toBe(1);
        expect(withAttribute.size).toBe(2);
        expect(withAttribute).toContain([...regular][0]);
      } finally {
        if (originalBBox) Object.defineProperty(SVGElement.prototype, "getBBox", originalBBox);
        else Reflect.deleteProperty(SVGElement.prototype, "getBBox");
      }
    });
  });
});
