// @vitest-environment jsdom

import { estimateAnnotationTextWidth } from "@chemdraft/layout-engine";
import { PluginPanelReportSchema, type PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";
import { invoke } from "@tauri-apps/api/core";
import { Blob as NodeBlob } from "node:buffer";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { pngWithPhysicalDensity } from "../clipboard";
import { lastExportDirectory } from "../exportDirectory";
import { forgetOwnPictureCopy, ownPictureCopyFor } from "../ownPictureCopy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  copySpectrumToClipboard,
  estimatedPeakLabel,
  exportSpectrumFigure,
  noteLines,
  spectrumPeaksForMode,
  observeFrequencyMHz,
  saveTextFile,
  saveBinaryFile,
  spectrumToPdf,
  spectrumToJcampDx,
  standaloneSpectrumSvg,
  svgToPngBlob
} from "./spectrumExport";
import {
  ANALYSIS_WINDOW_ACTION_EVENT,
  ANALYSIS_WINDOW_ACTION_RESULT_EVENT,
  requestCopySpectrumFromMain,
  requestSaveBinaryFileFromMain
} from "./panelBridge";

const nativeSave = vi.hoisted(() => vi.fn());
const nativeWriteTextFile = vi.hoisted(() => vi.fn());
const nativeWriteFile = vi.hoisted(() => vi.fn());
const writeClipboard = vi.hoisted(() => vi.fn());
const convertSvg = vi.hoisted(() => vi.fn());
const loadPdf = vi.hoisted(() => vi.fn());

vi.mock("../clipboard", async (original) => ({
  ...await original<typeof import("../clipboard")>(),
  writeClipboardItems: writeClipboard
}));
vi.mock("@chemdraft/export-engine/pdf", () => {
  loadPdf();
  return { exportSvgToPdf: convertSvg };
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: nativeSave }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: vi.fn(async (command: string, args: { event: string; payload: unknown }) => {
    // Mirror the native allowlisted forwarder: detached panels cannot emit events directly.
    if (command !== "plugin_panel_event_forward") throw new Error(`Unexpected command: ${command}`);
    await bridgeEmit(args.event, args.payload);
  })
}));
vi.mock("@tauri-apps/api/path", () => ({
  documentDir: async () => "/Users/chemist/Documents",
  join: async (...parts: string[]) => posix.join(...parts),
  dirname: async (path: string) => posix.dirname(path)
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: nativeWriteTextFile, writeFile: nativeWriteFile,
  stat: async () => ({ isDirectory: true })
}));
const bridgeEmit = vi.hoisted(() => vi.fn());
const bridgeListeners = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/event", () => ({
  emit: bridgeEmit,
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    bridgeListeners.set(name, handler);
    return () => bridgeListeners.delete(name);
  }
}));

const originalClipboardItem = globalThis.ClipboardItem;
beforeEach(() => vi.stubGlobal("Blob", NodeBlob));

afterEach(() => {
  lastExportDirectory.current = undefined;
  nativeSave.mockReset();
  nativeWriteTextFile.mockReset();
  nativeWriteFile.mockReset();
  writeClipboard.mockReset();
  convertSvg.mockReset();
  bridgeEmit.mockReset();
  bridgeListeners.clear();
  window.history.replaceState(null, "", "/");
  delete (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (originalClipboardItem) {
    globalThis.ClipboardItem = originalClipboardItem;
  } else {
    Reflect.deleteProperty(globalThis, "ClipboardItem");
  }
});

const spectrum: PluginLinkedFigureSpectrum = {
  nucleus: "1H",
  domain: { min: 0, max: 8 },
  reversed: true,
  peaks: [
    { id: "a", ppm: 1.2, intensity: 3, atomIndices: [1] },
    { id: "b", ppm: 7.26, intensity: 5, atomIndices: [0] }
  ]
};

describe("estimatedPeakLabel", () => {
  it.each([
    ["7.18", true, "7.18 est."],
    ["7.18 est.", true, "7.18 est."],
    ["≈ 7.18 est", true, "≈ 7.18 est"],
    ["7.18", false, "7.18"],
    ["7.18", undefined, "7.18"],
    ["7.18 (HOSE)", true, "7.18 (HOSE) est."],
    ["forest", true, "forest est."]
  ])("labels %j, estimated %s, as %j", (label, estimated, expected) => {
    expect(estimatedPeakLabel(label, estimated)).toBe(expected);
  });

  it("marks the labels of display peaks, a missing label and an alternative included", () => {
    const peaks = [{ id: "a", ppm: 7.18, alternativePpm: 7.4, intensity: 1, atomIndices: [0], estimated: true },
      { id: "b", ppm: 2.5, intensity: 1, label: "2.50", atomIndices: [1] }];
    expect(spectrumPeaksForMode(peaks, "both").map((peak) => peak.label)).toEqual(["7.18 est.", "7.40 est.", "2.50"]);
    expect(spectrumPeaksForMode(peaks, "primary").map((peak) => peak.label)).toEqual(["7.18 est.", "2.50"]);
  });

  it("keeps the comparison number of a line without a label, and only marks it", () => {
    const peaks = [{ id: "a", ppm: 3.3, alternativePpm: 3.7, intensity: 1, label: "", atomIndices: [0] },
      { id: "b", ppm: 2.5, alternativePpm: 2.9, intensity: 1, label: "2.50", atomIndices: [1] }];
    expect(spectrumPeaksForMode(peaks, "both").map((peak) => [peak.label, peak.ofUnlabeledLine === true]))
      .toEqual([["", false], ["3.70", true], ["2.50", false], ["2.90", false]]);
  });
});

describe("spectrumToJcampDx", () => {
  it.each([undefined, false])("preserves the original JCAMP bytes when estimated is %s", (estimated) => {
    const jdx = spectrumToJcampDx({
      ...spectrum,
      comparison: { primaryLabel: "HOSE", alternativeLabel: "increment" },
      peaks: spectrum.peaks.map((peak) => ({ ...peak, estimated }))
    });
    expect(jdx).toBe(`##TITLE=Predicted NMR spectrum
##JCAMP-DX=5.01
##DATA TYPE=NMR PEAK TABLE
##DATA CLASS=PEAK TABLE
##ORIGIN=ChemDraft NMR predictor
##OWNER=UNKNOWN
##.OBSERVE FREQUENCY=400
##.OBSERVE NUCLEUS=^1H
##$CHEMDRAFT PROTON FREQUENCY=400
##$CHEMDRAFT COMPARISON MODE=HOSE
##$CHEMDRAFT PRIMARY METHOD=HOSE
##$CHEMDRAFT ALTERNATIVE METHOD=increment
##$CHEMDRAFT INTENSITY SEMANTICS=Predicted equivalent-nuclei count; not experimental integration
##XUNITS=PPM
##YUNITS=ARBITRARY UNITS
##NPOINTS=2
##PEAK TABLE=(XY..XY)
7.2600, 5.000
1.2000, 3.000
##END=
`);
  });

  it("keeps the existing estimate flag through report validation and discloses an all-estimate spectrum", () => {
    const report = PluginPanelReportSchema.parse({ title: "Prediction", sections: [{
      kind: "linkedFigure",
      spectrum: {
        ...spectrum,
        comparison: { primaryLabel: "HOSE", alternativeLabel: "increment" },
        peaks: spectrum.peaks.map((peak) => ({ ...peak, estimated: true }))
      }
    }] });
    const section = report.sections[0]!;
    if (section.kind !== "linkedFigure") throw new Error("Expected linked figure");
    expect(section.spectrum.peaks.every((peak) => peak.estimated)).toBe(true);
    const jdx = spectrumToJcampDx(section.spectrum);
    expect(jdx).toContain("##$CHEMDRAFT RULE ESTIMATES=Shift estimates are present\n");
    expect(jdx).toContain("$$ Estimated peak: 7.2600 ppm; atom indices (0-based): 0; variant: primary\n");
    expect(jdx).toContain("$$ Estimated peak: 1.2000 ppm; atom indices (0-based): 1; variant: primary\n");
    expect(jdx).toContain("##$CHEMDRAFT PRIMARY METHOD=Estimates\n");
    expect(jdx).not.toContain("HOSE");
    expect(jdx.split("##PEAK TABLE=(XY..XY)\n")[1]).toBe("7.2600, 5.000\n1.2000, 3.000\n##END=\n");
  });

  it.each(["primary", "both"] as const)("scopes lookup attribution and lists only estimated peaks in %s mode", (comparisonMode) => {
    const jdx = spectrumToJcampDx({
      ...spectrum,
      comparison: { primaryLabel: "HOSE", alternativeLabel: "increment" },
      peaks: [
        spectrum.peaks[0]!,
        { ...spectrum.peaks[1]!, estimated: true, alternativePpm: 7.5, atomIndices: [0, 2] }
      ]
    }, { comparisonMode });
    expect(jdx).toContain("##$CHEMDRAFT RULE ESTIMATES=Shift estimates are present\n");
    expect(jdx).toContain("##$CHEMDRAFT PRIMARY METHOD=HOSE (non-estimated primary peaks only); estimates\n");
    expect(jdx).not.toContain("##$CHEMDRAFT COMPARISON MODE=HOSE\n");
    expect(jdx).toContain("$$ Estimated peak: 7.2600 ppm; atom indices (0-based): 0, 2; variant: primary\n");
    expect(jdx).not.toContain("$$ Estimated peak: 1.2000");
    expect(jdx.includes("$$ Estimated peak: 7.5000 ppm; atom indices (0-based): 0, 2; variant: alternative\n"))
      .toBe(comparisonMode === "both");
  });

  it("discloses estimates without comparison labels or atom assignments", () => {
    const jdx = spectrumToJcampDx({ ...spectrum, peaks: [{ ...spectrum.peaks[0]!, estimated: true, atomIndices: [] }] });
    expect(jdx).toContain("Shift estimates are present");
    expect(jdx).toContain("1.2000 ppm; atom indices (0-based): not provided");
  });

  it("omits absent method labels, supplies ownership status, and keeps every header ASCII", () => {
    const jdx = spectrumToJcampDx(spectrum, { title: "Predicted ¹³C NMR\n##OWNER=Injected" });
    expect(jdx).toMatch(/^##TITLE=Predicted 13C NMR ##OWNER=Injected\n/);
    expect(jdx).not.toContain("PRIMARY METHOD=");
    expect(jdx).not.toContain("ALTERNATIVE METHOD=");
    expect(jdx).toContain("\n##OWNER=UNKNOWN\n");
    expect(jdx).toMatch(/^[\x00-\x7f]*$/);
    const labelled = spectrumToJcampDx({ ...spectrum, comparison: { primaryLabel: "méthode", alternativeLabel: "δ check" } });
    expect(labelled).toContain("PRIMARY METHOD=methode");
    expect(labelled).toMatch(/^[\x00-\x7f]*$/);
  });
  it("emits a JCAMP-DX peak table with nucleus + frequency, peaks ppm-descending", () => {
    const jdx = spectrumToJcampDx(spectrum, { title: "Predicted 1H NMR", freqMHz: 400 });
    expect(jdx).toContain("##JCAMP-DX=5.01");
    expect(jdx).toContain("##DATA TYPE=NMR PEAK TABLE");
    expect(jdx).toContain("##.OBSERVE NUCLEUS=^1H");
    expect(jdx).toContain("##.OBSERVE FREQUENCY=400");
    expect(jdx).toContain("##PEAK TABLE=(XY..XY)");
    expect(jdx.trimEnd().endsWith("##END=")).toBe(true);

    const body = jdx.split("##PEAK TABLE=(XY..XY)\n")[1];
    expect(body.startsWith("7.2600, 5.000")).toBe(true); // highest ppm first
    expect(body).toContain("1.2000, 3.000");
  });

  it("maps ¹³C to the ^13C token", () => {
    expect(spectrumToJcampDx({ ...spectrum, nucleus: "13C" })).toContain("##.OBSERVE NUCLEUS=^13C");
  });

  it("exports the selected cross-check view instead of silently reverting to primary peaks", () => {
    const crossChecked: PluginLinkedFigureSpectrum = {
      ...spectrum,
      comparison: { primaryLabel: "HOSE", alternativeLabel: "increment", alternativeMarker: "ᵢ" },
      peaks: [{ id: "cc", ppm: 2, alternativePpm: 2.9, intensity: 1, atomIndices: [0] }]
    };

    const hose = spectrumToJcampDx(crossChecked, { comparisonMode: "primary" });
    expect(hose).toContain("2.0000, 1.000");
    expect(hose).not.toContain("2.9000, 1.000");
    expect(hose).toContain("##$CHEMDRAFT COMPARISON MODE=HOSE");
    expect(hose).toContain("##$CHEMDRAFT ALTERNATIVE METHOD=increment");
    expect(hose).toContain("##NPOINTS=1");

    const both = spectrumToJcampDx(crossChecked, { comparisonMode: "both" });
    expect(both).toContain("2.9000, 1.000");
    expect(both).toContain("2.0000, 1.000");
    expect(both).toContain("##NPOINTS=2");
  });

  it("normalizes a stale show-both export to the primary method when no alternatives exist", () => {
    const hoseOnly: PluginLinkedFigureSpectrum = {
      ...spectrum,
      comparison: { primaryLabel: "HOSE", alternativeLabel: "increment", alternativeMarker: "ᵢ" }
    };
    const jdx = spectrumToJcampDx(hoseOnly, { comparisonMode: "both" });
    expect(jdx).toContain("##$CHEMDRAFT COMPARISON MODE=HOSE");
    expect(jdx).toContain("##NPOINTS=2");
  });

  it("derives a 13C observe frequency from the proton-rated field and preserves intensity semantics", () => {
    const carbon = spectrumToJcampDx({ ...spectrum, nucleus: "13C" }, { protonFrequencyMHz: 300 });
    expect(observeFrequencyMHz("13C", 300)).toBeCloseTo(75.434859, 6);
    expect(carbon).toContain("##.OBSERVE FREQUENCY=75.434859");
    expect(carbon).toContain("##$CHEMDRAFT PROTON FREQUENCY=300");
    expect(carbon).toContain("Predicted equivalent-nuclei count; not experimental integration");
  });
});

describe("observeFrequencyMHz", () => {
  // Expected frequencies are |γ(X)/γ(1H)| × the proton-rated field, written out per nucleus.
  it.each([
    ["1H", 300, 300], ["1H", 400, 400], ["1H", 600, 600],
    ["2H", 300, 46.051826], ["2H", 400, 61.402435], ["2H", 600, 92.103653],
    ["11B", 300, 96.2514], ["11B", 400, 128.3352], ["11B", 600, 192.5028],
    ["13C", 300, 75.434859], ["13C", 400, 100.579812], ["13C", 600, 150.869718],
    ["15N", 300, 30.398735], ["15N", 400, 40.531647], ["15N", 600, 60.797471],
    ["19F", 300, 282.260095], ["19F", 400, 376.346793], ["19F", 600, 564.520189],
    ["29Si", 300, 59.6115], ["29Si", 400, 79.482], ["29Si", 600, 119.223],
    ["31P", 300, 121.442226], ["31P", 400, 161.922968], ["31P", 600, 242.884452]
  ] as const)("observes %s at a %s MHz proton field at %s MHz", (nucleus, field, expected) => {
    const observed = observeFrequencyMHz(nucleus, field)!;
    expect(observed).toBeCloseTo(expected, 5);
    // Negative-γ nuclei (15N, 29Si) still report a positive frequency.
    expect(observed).toBeGreaterThan(0);
    expect(spectrumToJcampDx({ ...spectrum, nucleus }, { protonFrequencyMHz: field }))
      .toContain(`##.OBSERVE FREQUENCY=${expected}`);
  });

  it.each(["195Pt", "17O", "7Li", "X", "", "constructor", "__proto__", "toString"])(
    "reports no observe frequency for %j instead of reusing the proton frequency", (nucleus) => {
      expect(observeFrequencyMHz(nucleus, 300)).toBeUndefined();
      const jdx = spectrumToJcampDx({ ...spectrum, nucleus }, { protonFrequencyMHz: 300 });
      expect(jdx).not.toContain("##.OBSERVE FREQUENCY");
      // The instrument rating itself is still recorded, labeled as the proton frequency.
      expect(jdx).toContain("##$CHEMDRAFT PROTON FREQUENCY=300");
    }
  );

  it("reports no observe frequency for a non-finite field", () => {
    expect(observeFrequencyMHz("31P", Number.NaN)).toBeUndefined();
    expect(observeFrequencyMHz("31P", Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});

describe("standaloneSpectrumSvg", () => {
  // SHA-256 values of the exporter's output. They changed once, only by the two style rules that gave a
  // rule estimate a gray, dashed, italic look; the rest of the bytes are as first recorded.
  it.each([
    ["primary", "8dc3cc96da5fa67b9f5e3439d9ad3cf126cd7fbea054b209f07a868c2afff2e6"],
    ["both", "ca6095a088b8c279ac2d642c8fd8f39c01d2b6c1fef2cb62adb513ccf50e9d7b"]
  ])("preserves the original %s SVG bytes without estimates", (mode, expectedHash) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 680 240");
    svg.innerHTML = '<path class="lf-curve" d="M0 0 L10 10"/>' +
      (mode === "both" ? '<path class="lf-curve is-alternative" d="M0 10 L10 0"/>' : "");
    const out = standaloneSpectrumSvg(svg, "increment", "HOSE", spectrum.peaks);
    expect(createHash("sha256").update(out).digest("hex")).toBe(expectedHash);
  });

  it.each(["¹H", "¹³C"])("replaces %s interaction hints with a static export description", (nucleus) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const description = `Predicted ${nucleus} spectrum`;
    const liveLabel = `${description}; scroll to zoom, drag to pan`;
    svg.setAttribute("aria-label", liveLabel);
    const out = standaloneSpectrumSvg(svg);
    const exported = new DOMParser().parseFromString(out, "image/svg+xml").documentElement;
    expect(exported.getAttribute("aria-label")).toBe(description);
    expect(out).not.toMatch(/scroll|zoom|drag|pan/i);
    expect(svg.getAttribute("aria-label")).toBe(liveLabel);
  });

  it.each(["0 0 680 240", "25 35 680 240"])("places the note it adds inside a picture whose viewBox is %s", (viewBox) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", viewBox);
    const [left, top] = viewBox.split(" ").map(Number) as [number, number];
    const exported = new DOMParser().parseFromString(standaloneSpectrumSvg(svg), "image/svg+xml").documentElement;
    const note = exported.querySelector(".lf-spectrum-note")!;
    expect([Number(note.getAttribute("x")), Number(note.getAttribute("y"))]).toEqual([left + 18, top + 11]);
    // One line, so the picture keeps its size.
    expect(exported.querySelectorAll(".lf-spectrum-note")).toHaveLength(1);
    expect(exported.getAttribute("viewBox")).toBe(viewBox);
  });

  it("supplies a static description when the source has no label", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    expect(standaloneSpectrumSvg(svg)).toContain('aria-label="Predicted NMR spectrum"');
  });

  it("wraps the live svg into a self-contained, styled SVG document", () => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg") as SVGSVGElement;
    svg.setAttribute("viewBox", "0 0 680 240");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("class", "lf-curve is-estimated");
    path.setAttribute("d", "M0 0 L10 10");
    svg.appendChild(path);
    const alternativePath = document.createElementNS(ns, "path");
    alternativePath.setAttribute("class", "lf-curve is-alternative");
    alternativePath.setAttribute("d", "M0 10 L10 0");
    svg.appendChild(alternativePath);

    const out = standaloneSpectrumSvg(svg, "increment", "HOSE");
    expect(out.startsWith("<?xml")).toBe(true);
    expect(out).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(out).toContain('width="680"');
    expect(out).toContain('height="240"');
    expect(out).toContain(".lf-curve{fill:none;stroke:#2f7d6f"); // inlined style travels with the copy
    // A rule estimate is drawn like every other primary peak: no rule of its own, no gray, no dashes.
    expect(out).not.toContain(".lf-curve.is-estimated{");
    expect(out).not.toContain(".lf-peak-label.is-estimated{");
    expect(out).toContain(".lf-curve.is-alternative{stroke:#b5651d");
    expect(out).toContain('class="lf-curve is-estimated"'); // original provenance class preserved
    expect(out).toContain('class="lf-curve is-alternative"');
    expect(out).toContain("Height = predicted equivalent nuclei (not experimental integration)");
    expect(out).toContain("peaks labeled est. are estimates");
    expect(out).not.toContain("gray");
    expect(out).toContain("dashed orange = increment");
    expect(out).not.toContain("HOSE"); // all primary peaks are rule estimates
    expect(out).toContain('data-comparison-mode="both"');
    expect(out).toContain('data-primary-method="Estimates"');
    expect(out).toContain("stroke-dasharray:5 3");
  });

  it("does not claim an orange comparison series when a copied SVG has only primary peaks", () => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg") as SVGSVGElement;
    svg.setAttribute("viewBox", "0 0 680 240");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("class", "lf-curve");
    path.setAttribute("d", "M0 0 L10 10");
    svg.appendChild(path);

    const out = standaloneSpectrumSvg(svg, "increment", "HOSE");
    // A plain-primary spectrum makes no confidence or provenance claims it cannot show (ADR-0025).
    expect(out).not.toContain("lower confidence");
    expect(out).not.toContain("peaks labeled est. are estimates");
    expect(out).not.toContain("orange = increment");
    expect(out).toContain("method = HOSE only");
    expect(out).toContain('data-comparison-mode="primary"');
  });

  it.each(["all", "mixed"])("retains %s estimate disclosure even when the estimated trace is hidden", (mode) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.innerHTML = '<path class="lf-curve is-active" d="M0 0 L10 10"/>';
    const peaks = spectrum.peaks.map((peak, index) => ({ ...peak, estimated: mode === "all" || index === 0 }));
    const out = standaloneSpectrumSvg(svg, "increment", "HOSE", peaks);
    const exported = new DOMParser().parseFromString(out, "image/svg+xml").documentElement;
    expect(exported.querySelector(".lf-spectrum-note")?.textContent).toContain("peaks labeled est. are estimates");
    expect(out).not.toContain("method = HOSE only");
    if (mode === "all") expect(out).not.toContain("HOSE");
    else expect(out).toContain("HOSE = non-estimated primary peaks only");
  });
});

describe("copySpectrumToClipboard", () => {
  it("writes both optional native SVG flavors alongside PNG without text", async () => {
    vi.stubGlobal("Blob", NodeBlob);
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    writeClipboard.mockResolvedValue({ ok: true });
    await expect(copySpectrumToClipboard("<svg/>", async () => new Blob([tinyPng], { type: "image/png" }))).resolves.toBe("image");
    expect(writeClipboard).toHaveBeenCalledWith([
      { type: "image/png", bytes: expect.any(Uint8Array), required: true },
      { type: "public.svg-image", text: "<svg/>", required: false },
      { type: "image/svg+xml", text: "<svg/>", required: false }
    ]);
    expect(writeClipboard.mock.calls[0][0][0].bytes).toEqual(tinyPng);
  });
  it("initiates ClipboardItem.write synchronously while PNG rasterization remains promise-backed", async () => {
    type ClipboardPayload = Record<string, Blob | Promise<Blob>>;
    class TestClipboardItem {
      static supports(type: string): boolean { return type === "image/svg+xml"; }
      static latest: TestClipboardItem | undefined;
      readonly types = ["image/png", "image/svg+xml"];
      readonly presentationStyle = "unspecified" as const;
      constructor(readonly payload: ClipboardPayload) {
        TestClipboardItem.latest = this;
      }
      async getType(type: string): Promise<Blob> {
        return await this.payload[type];
      }
    }
    globalThis.ClipboardItem = TestClipboardItem as unknown as typeof ClipboardItem;

    let resolvePng: ((blob: Blob | null) => void) | undefined;
    const rasterize = vi.fn(
      () =>
        new Promise<Blob | null>((resolve) => {
          resolvePng = resolve;
        })
    );
    const write = vi.fn((items: ClipboardItem[]) => items[0].getType("image/png").then(() => undefined));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write, writeText: vi.fn() }
    });

    const pending = copySpectrumToClipboard("<svg/>", rasterize);
    expect(rasterize).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce(); // called before resolvePng: user activation is still live
    expect(TestClipboardItem.latest?.payload["image/png"]).toBeInstanceOf(Promise);
    expect(TestClipboardItem.latest?.payload["image/svg+xml"]).toBeInstanceOf(Blob);
    expect(TestClipboardItem.latest?.payload["text/plain"]).toBeUndefined();

    resolvePng?.(new Blob([tinyPng], { type: "image/png" }));
    await expect(pending).resolves.toBe("image");
  });

  it("records a browser copy's picture and density, only once it was written", async () => {
    vi.stubGlobal("ClipboardItem", class { constructor(_contents: unknown) {} });
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
    const stamped = pngWithPhysicalDensity(tinyPng, 288);
    const rasterize = async () => new Blob([new Uint8Array(stamped)], { type: "image/png" });
    const pixels = { width: 1, height: 1, data: Uint8Array.of(1, 2, 3, 4) };
    const decode = vi.fn(async () => pixels);
    vi.stubGlobal("createImageBitmap", async () => ({ ...pixels, close() {} }));
    vi.stubGlobal("OffscreenCanvas", class {
      getContext() { return { drawImage() {}, getImageData: () => pixels }; }
    });

    await expect(copySpectrumToClipboard("<svg/>", rasterize)).resolves.toBe("image");
    expect((await ownPictureCopyFor(tinyPng, decode))?.pixelsPerInch).toBeCloseTo(288, 1);

    write.mockRejectedValue(new Error("denied"));
    await expect(copySpectrumToClipboard("<svg/>", rasterize)).resolves.toBe("none");
    await expect(ownPictureCopyFor(tinyPng, decode)).resolves.toBeUndefined();
  });

  it("records nothing when something else was copied while the picture was being written", async () => {
    vi.stubGlobal("ClipboardItem", class { constructor(_contents: unknown) {} });
    let written!: () => void;
    Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { write: () => new Promise<void>(resolve => { written = resolve; }) } });
    const copy = copySpectrumToClipboard("<svg/>",
      async () => new Blob([new Uint8Array(pngWithPhysicalDensity(tinyPng, 288))], { type: "image/png" }));
    forgetOwnPictureCopy();
    written();
    await expect(copy).resolves.toBe("image");
    const decode = vi.fn();
    await expect(ownPictureCopyFor(tinyPng, decode)).resolves.toBeUndefined();
    expect(decode).not.toHaveBeenCalled();
  });

  it.each([false, undefined])("omits unsupported SVG when supports returns %s and never writes text", async (support) => {
    let payload: Record<string, Blob | Promise<Blob>> = {};
    class TestItem {
      static supports = support === undefined ? undefined : () => support;
      constructor(contents: typeof payload) { payload = contents; }
    }
    vi.stubGlobal("ClipboardItem", TestItem);
    const write = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write, writeText } });
    await expect(copySpectrumToClipboard("<svg/>", async () => new Blob([tinyPng], { type: "image/png" }))).resolves.toBe("image");
    expect(Object.keys(payload)).toEqual(["image/png"]);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("returns none for unavailable or rejected image copy without a source-text fallback", async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await expect(copySpectrumToClipboard("<svg/>")).resolves.toBe("none");
    vi.stubGlobal("ClipboardItem", class { constructor(_contents: unknown) {} });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { write: vi.fn().mockRejectedValue(new Error("denied")), writeText }
    });
    await expect(copySpectrumToClipboard("<svg/>", async () => null)).resolves.toBe("none");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("routes desktop panel copy to the document and returns its real result", async () => {
    vi.stubGlobal("Blob", NodeBlob);
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel");
    bridgeEmit.mockImplementation(async (_name: string, action: { requestId: string }) => {
      bridgeListeners.get(ANALYSIS_WINDOW_ACTION_RESULT_EVENT)?.({ payload: { requestId: action.requestId, ok: false } });
    });
    await expect(copySpectrumToClipboard("<svg/>", async () => new Blob([tinyPng], { type: "image/png" }))).resolves.toBe("none");
    expect(bridgeEmit).toHaveBeenCalledWith(ANALYSIS_WINDOW_ACTION_EVENT,
      expect.objectContaining({ kind: "copySpectrum", pngBase64: pngBase64, svg: "<svg/>" }));
    expect(bridgeListeners.size).toBe(0);
  });

  it("times out unanswered image requests and ignores results for other requests", async () => {
    vi.useFakeTimers();
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel");
    bridgeEmit.mockImplementation(async () => {
      bridgeListeners.get(ANALYSIS_WINDOW_ACTION_RESULT_EVENT)?.({ payload: { requestId: "other", ok: true } });
    });
    const result = requestCopySpectrumFromMain("cG5n", "<svg/>");
    await vi.advanceTimersByTimeAsync(10_001);
    await expect(result).resolves.toBe(false);
    expect(bridgeListeners.size).toBe(0);
  });

  it("reports binary bridge transport failure and unsubscribes", async () => {
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel");
    bridgeEmit.mockRejectedValue(new Error("document closed"));
    await expect(requestSaveBinaryFileFromMain("spectrum.png", "cG5n", "png")).resolves.toBe("failed");
    expect(bridgeListeners.size).toBe(0);
  });
});

const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const tinyPng = Uint8Array.from(atob(pngBase64), (c) => c.charCodeAt(0));

describe("spectrum picture exports", () => {
  it.each(["svg", "png", "pdf"] as const)("passes estimate captions to the %s writer", async (format) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const markup = standaloneSpectrumSvg(svg, "increment", "HOSE", [{ ...spectrum.peaks[0]!, estimated: true }]);
    const dependencies = {
      rasterize: vi.fn(async (_markup: string) => new Blob([tinyPng], { type: "image/png" })),
      pdf: vi.fn(async (_markup: string) => new TextEncoder().encode("%PDF-1.4")),
      saveText: vi.fn().mockResolvedValue("saved"), saveBinary: vi.fn().mockResolvedValue("saved")
    };
    await expect(exportSpectrumFigure(format, markup, "1H", dependencies)).resolves.toBe("saved");
    const forwarded = format === "svg" ? dependencies.saveText.mock.calls[0]![1]
      : (format === "png" ? dependencies.rasterize : dependencies.pdf).mock.calls[0]![0];
    const exported = new DOMParser().parseFromString(forwarded, "image/svg+xml").documentElement;
    expect(exported.querySelector(".lf-spectrum-note")?.textContent).toContain("peaks labeled est. are estimates");
    expect(forwarded).not.toContain("HOSE");
  });
  it("loads the export-engine main entry without the PDF pipeline", async () => {
    await import("@chemdraft/export-engine");
    expect(loadPdf).not.toHaveBeenCalled();
  });
  it("declines rasterization without a DOM and refuses excessive raster dimensions", async () => {
    vi.stubGlobal("Image", undefined);
    vi.stubGlobal("DOMParser", undefined);
    await expect(svgToPngBlob("<svg/>")).resolves.toBeNull();
    vi.unstubAllGlobals();
    await expect(svgToPngBlob('<svg width="100000" height="100000"/>')).resolves.toBeNull();
    await expect(svgToPngBlob("<svg/>", Number.NaN)).resolves.toBeNull();
  });
  it.each([2, 3, 12])("embeds %sx96 dpi and uses the SVG CSS dimensions for rasterization", async (scale) => {
    vi.stubGlobal("Blob", NodeBlob);
    vi.stubGlobal("Image", class {
      onload?: () => void;
      set src(_value: string) { this.onload?.(); }
    });
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:svg"), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    let rasterSize: number[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
      rasterSize = [this.width, this.height];
      callback(new Blob([tinyPng], { type: "image/png" }));
    });
    const blob = await svgToPngBlob('<svg width="340" height="120" viewBox="0 0 680 240"/>', scale);
    expect(rasterSize).toEqual([340 * scale, 120 * scale]);
    expect(blob?.type).toBe("image/png");
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    const tagOffset = new TextDecoder("latin1").decode(bytes).indexOf("pHYs");
    expect(tagOffset).toBeGreaterThan(0);
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(tagOffset + 4)).toBe(Math.round(scale * 96 / 0.0254));
    expect(view.getUint32(tagOffset + 8)).toBe(Math.round(scale * 96 / 0.0254));
    expect(bytes[tagOffset + 12]).toBe(1);
  });

  it.each(["png", "svg", "pdf"] as const)("exports %s with its own filename, title and writer", async (format) => {
    vi.stubGlobal("Blob", NodeBlob);
    const dependencies = {
      rasterize: vi.fn(async () => new Blob([tinyPng], { type: "image/png" })),
      pdf: vi.fn(async () => new TextEncoder().encode("%PDF-1.4")),
      saveText: vi.fn().mockResolvedValue("saved"), saveBinary: vi.fn().mockResolvedValue("cancelled")
    };
    await expect(exportSpectrumFigure(format, "<svg/>", "13C", dependencies)).resolves.toBe(format === "svg" ? "saved" : "cancelled");
    const options = expect.objectContaining({ title: `Export spectrum as ${format.toUpperCase()}`, extensions: [format] });
    if (format === "svg") {
      expect(dependencies.saveText).toHaveBeenCalledWith("predicted-13C-nmr.svg", "<svg/>", options);
      expect(dependencies.saveBinary).not.toHaveBeenCalled();
    } else {
      expect(dependencies.saveBinary.mock.calls[0][0]).toBe(`predicted-13C-nmr.${format}`);
      expect(Array.from(dependencies.saveBinary.mock.calls[0][1] as Uint8Array)).toEqual(
        Array.from(format === "pdf" ? new TextEncoder().encode("%PDF-1.4") : tinyPng)
      );
      expect(dependencies.saveBinary.mock.calls[0][2]).toEqual(options);
      expect(dependencies.saveText).not.toHaveBeenCalled();
    }
    expect(dependencies.pdf).toHaveBeenCalledTimes(format === "pdf" ? 1 : 0);
    expect(dependencies.rasterize).toHaveBeenCalledTimes(format === "png" ? 1 : 0);
  });

  it("reports conversion failures without claiming a save", async () => {
    const dependencies = { rasterize: vi.fn(async () => null), pdf: vi.fn(async () => { throw new Error("failed"); }), saveText: vi.fn(), saveBinary: vi.fn() };
    await expect(exportSpectrumFigure("png", "<svg/>", "13C", dependencies)).resolves.toBe("failed");
    await expect(exportSpectrumFigure("pdf", "<svg/>", "13C", dependencies)).resolves.toBe("failed");
    expect(dependencies.saveBinary).not.toHaveBeenCalled();
  });

  it.each([2, 3])("rasterizes a picture whose viewBox starts above zero at its width and height, at %sx", async (scale) => {
    vi.stubGlobal("Blob", NodeBlob);
    vi.stubGlobal("Image", class {
      onload?: () => void;
      set src(_value: string) { this.onload?.(); }
    });
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:svg"), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    let rasterSize: number[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback) {
      rasterSize = [this.width, this.height];
      callback(new Blob([tinyPng], { type: "image/png" }));
    });
    // The NMR look's picture: 680 wide, taller than the old 240, with its note above the drawing.
    await svgToPngBlob('<svg width="680" height="417" viewBox="0 -28 680 417"/>', scale);
    expect(rasterSize).toEqual([680 * scale, 417 * scale]);
  });

  it("passes the SVG dimensions to the shared PDF converter", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    convertSvg.mockResolvedValue({ bytes });
    const svg = '<svg width="340" height="120" viewBox="0 0 680 240"/>';
    await expect(spectrumToPdf(svg)).resolves.toBe(bytes);
    expect(loadPdf).toHaveBeenCalledOnce();
    expect(convertSvg).toHaveBeenCalledWith(svg, { outputWidth: 340, outputHeight: 120 });
  });

  it("passes the size of a picture whose viewBox starts above zero to the shared PDF converter, not the old 680 x 240", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    convertSvg.mockResolvedValue({ bytes });
    const svg = '<svg width="680" height="417.5" viewBox="0 -28 680 417.5"/>';
    await expect(spectrumToPdf(svg)).resolves.toBe(bytes);
    expect(convertSvg).toHaveBeenCalledWith(svg, { outputWidth: 680, outputHeight: 417.5 });
    // Without width and height it takes the box of the viewBox, never the usual size.
    const bare = '<svg viewBox="0 -28 680 417"/>';
    await spectrumToPdf(bare);
    expect(convertSvg).toHaveBeenLastCalledWith(bare, { outputWidth: 680, outputHeight: 417 });
  });

  it("downloads SVG and binary files on the web with the requested MIME types", async () => {
    const createObjectURL = vi.fn((_blob: Blob) => "blob:download");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
    await expect(exportSpectrumFigure("svg", "<svg/>", "13C")).resolves.toBe("saved");
    await expect(saveBinaryFile("spectrum.png", tinyPng, { title: "PNG", formatLabel: "PNG", extensions: ["png"], mimeType: "image/png" })).resolves.toBe("saved");
    expect(downloads).toEqual(["predicted-13C-nmr.svg", "spectrum.png"]);
    expect(createObjectURL.mock.calls.map(([blob]) => blob.type)).toEqual(["image/svg+xml", "image/png"]);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it("saves desktop binaries with the native dialog and reports cancellation and disk failure", async () => {
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const options = { title: "Export spectrum as PNG", formatLabel: "PNG", extensions: ["png"], mimeType: "image/png" };
    nativeSave.mockResolvedValue("/tmp/spectrum.png");
    nativeWriteFile.mockResolvedValue(undefined);
    await expect(saveBinaryFile("spectrum.png", tinyPng, options)).resolves.toBe("saved");
    expect(nativeWriteFile).toHaveBeenCalledWith("/tmp/spectrum.png", tinyPng);
    expect(nativeSave).toHaveBeenCalledWith(expect.objectContaining({ title: options.title, defaultPath: "/Users/chemist/Documents/spectrum.png" }));
    expect(lastExportDirectory.current).toBe("/tmp");
    nativeSave.mockResolvedValue("/other/spectrum.png");
    nativeWriteFile.mockRejectedValue(new Error("disk full"));
    await expect(saveBinaryFile("spectrum.png", tinyPng, options)).resolves.toBe("failed");
    expect(lastExportDirectory.current).toBe("/tmp");
    nativeSave.mockResolvedValue(null);
    await expect(saveBinaryFile("spectrum.png", tinyPng, options)).resolves.toBe("cancelled");
    expect(lastExportDirectory.current).toBe("/tmp");
  });

  it("forwards desktop panel PNG without opening a panel dialog", async () => {
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel");
    bridgeEmit.mockImplementation(async (_name: string, action: { requestId: string }) => {
      bridgeListeners.get(ANALYSIS_WINDOW_ACTION_RESULT_EVENT)?.({ payload: { requestId: action.requestId, result: "saved" } });
    });
    await expect(saveBinaryFile("spectrum.png", tinyPng, {
      title: "Export spectrum as PNG", formatLabel: "PNG", extensions: ["png"], mimeType: "image/png"
    })).resolves.toBe("saved");
    expect(bridgeEmit).toHaveBeenCalledWith(ANALYSIS_WINDOW_ACTION_EVENT,
      expect.objectContaining({ kind: "saveBinaryFile", filename: "spectrum.png", bytesBase64: pngBase64, format: "png" }));
    const action = bridgeEmit.mock.calls[0][1];
    expect(action).not.toHaveProperty("mimeType");
    expect(action).not.toHaveProperty("extensions");
    expect(action).not.toHaveProperty("title");
    expect(nativeSave).not.toHaveBeenCalled();
    expect(bridgeListeners.size).toBe(0);
  });

  it("requests host PDF generation from SVG and never forwards panel-authored PDF bytes", async () => {
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel");
    bridgeEmit.mockImplementation(async (_name: string, action: { requestId: string }) => {
      bridgeListeners.get(ANALYSIS_WINDOW_ACTION_RESULT_EVENT)?.({ payload: { requestId: action.requestId, result: "saved" } });
    });
    await expect(exportSpectrumFigure("pdf", "<svg/>", "13C")).resolves.toBe("saved");
    expect(bridgeEmit).toHaveBeenCalledWith(ANALYSIS_WINDOW_ACTION_EVENT,
      expect.objectContaining({ kind: "saveTextFile", filename: "predicted-13C-nmr.pdf", text: "<svg/>", format: "pdf" }));
    expect(convertSvg).not.toHaveBeenCalled();
    bridgeEmit.mockClear();
    await expect(saveBinaryFile("spectrum.pdf", new TextEncoder().encode("%PDF-1.4 /OpenAction /JavaScript"), {
      title: "PDF", formatLabel: "PDF", extensions: ["pdf"], mimeType: "application/pdf"
    })).resolves.toBe("failed");
    expect(bridgeEmit).not.toHaveBeenCalled();
    expect(nativeSave).not.toHaveBeenCalled();
  });

  it("refuses unsafe SVG before copying, saving, rasterizing or PDF conversion", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://attacker.invalid/x"/><a href="https://attacker.invalid">link</a><script/></svg>';
    const rasterize = vi.fn();
    const createObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL });
    await expect(copySpectrumToClipboard(svg, rasterize)).resolves.toBe("none");
    await expect(svgToPngBlob(svg)).resolves.toBeNull();
    await expect(spectrumToPdf(svg)).rejects.toThrow("Invalid spectrum SVG");
    for (const format of ["svg", "png", "pdf"] as const) {
      await expect(exportSpectrumFigure(format, svg, "13C")).resolves.toBe("failed");
    }
    await expect(saveTextFile("spectrum.svg", svg, {
      title: "SVG", formatLabel: "SVG", extensions: ["svg"], mimeType: "image/svg+xml"
    })).resolves.toBe("failed");
    expect(rasterize).not.toHaveBeenCalled();
    expect(convertSvg).not.toHaveBeenCalled();
    expect(nativeSave).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});

describe("saveTextFile", () => {
  it("shares a successful text export's folder with binary exports and keeps it on cancel", async () => {
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    nativeSave.mockResolvedValueOnce("/tmp/exports/predicted.jdx");
    await expect(saveTextFile("predicted.jdx", "data", {
      title: "Export", formatLabel: "JCAMP-DX", extensions: ["jdx"], mimeType: "chemical/x-jcamp-dx"
    })).resolves.toBe("saved");
    expect(nativeWriteTextFile).toHaveBeenCalledWith("/tmp/exports/predicted.jdx", "data");
    expect(lastExportDirectory.current).toBe("/tmp/exports");
    nativeSave.mockResolvedValueOnce(null);
    await expect(saveBinaryFile("spectrum.png", tinyPng, {
      title: "PNG", formatLabel: "PNG", extensions: ["png"], mimeType: "image/png"
    })).resolves.toBe("cancelled");
    expect(nativeSave).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: "/tmp/exports/spectrum.png" }));
    expect(lastExportDirectory.current).toBe("/tmp/exports");
    expect(nativeWriteFile).not.toHaveBeenCalled();
  });

  it("reports a native write failure without falling through to a Tauri-inert browser download", async () => {
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    lastExportDirectory.current = "/previous/exports";
    nativeSave.mockResolvedValue("/tmp/predicted.jdx");
    nativeWriteTextFile.mockRejectedValue(new Error("disk full"));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");

    await expect(
      saveTextFile("predicted.jdx", "data", {
        title: "Export",
        formatLabel: "JCAMP-DX",
        extensions: ["jdx"],
        mimeType: "chemical/x-jcamp-dx"
      })
    ).resolves.toBe("failed");
    expect(click).not.toHaveBeenCalled();
    expect(lastExportDirectory.current).toBe("/previous/exports");
  });

  it("hands a report window's save to the main window instead of opening a dialog it cannot use", async () => {
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel&panelId=v1x61x62");
    bridgeEmit.mockImplementation(async (_name: string, action: { requestId: string }) => {
      bridgeListeners.get(ANALYSIS_WINDOW_ACTION_RESULT_EVENT)?.({
        payload: { requestId: action.requestId, result: "cancelled" }
      });
    });

    await expect(
      saveTextFile("predicted.jdx", "data", {
        title: "Export",
        formatLabel: "JCAMP-DX",
        extensions: ["jdx"],
        mimeType: "chemical/x-jcamp-dx"
      })
    ).resolves.toBe("cancelled");
    expect(nativeSave).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("plugin_panel_event_forward", {
      event: ANALYSIS_WINDOW_ACTION_EVENT,
      payload: expect.objectContaining({ kind: "saveTextFile", filename: "predicted.jdx", text: "data", format: "jcamp" })
    });
    expect(bridgeEmit).toHaveBeenCalledWith(
      ANALYSIS_WINDOW_ACTION_EVENT,
      expect.objectContaining({ kind: "saveTextFile", filename: "predicted.jdx", text: "data", format: "jcamp" })
    );
    expect(bridgeEmit.mock.calls[0][1]).not.toHaveProperty("mimeType");
    expect(bridgeEmit.mock.calls[0][1]).not.toHaveProperty("extensions");
    expect(bridgeEmit.mock.calls[0][1]).not.toHaveProperty("title");
    // The listener is gone once answered.
    expect(bridgeListeners.has(ANALYSIS_WINDOW_ACTION_RESULT_EVENT)).toBe(false);
  });

  it("reports failed when the request cannot reach the main window", async () => {
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel&panelId=v1x61x62");
    bridgeEmit.mockRejectedValue(new Error("event bridge unavailable"));
    await expect(
      saveTextFile("predicted.jdx", "data", {
        title: "Export",
        formatLabel: "JCAMP-DX",
        extensions: ["jdx"],
        mimeType: "chemical/x-jcamp-dx"
      })
    ).resolves.toBe("failed");
    expect(bridgeListeners.has(ANALYSIS_WINDOW_ACTION_RESULT_EVENT)).toBe(false);
  });

  it("keeps a save request alive while the user spends three minutes choosing a filename", async () => {
    vi.useFakeTimers();
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel");
    const result = saveTextFile("spectrum.svg", "<svg/>", {
      title: "SVG", formatLabel: "SVG", extensions: ["svg"], mimeType: "image/svg+xml"
    });
    await vi.advanceTimersByTimeAsync(180_000);
    const request = bridgeEmit.mock.calls.at(-1)![1] as { requestId: string };
    bridgeListeners.get(ANALYSIS_WINDOW_ACTION_RESULT_EVENT)?.({ payload: { requestId: request.requestId, result: "saved" } });
    await expect(result).resolves.toBe("saved");
    expect(bridgeListeners.size).toBe(0);
  });

  it("times out unanswered text saves and releases the reply listener", async () => {
    vi.useFakeTimers();
    (globalThis as typeof globalThis & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    window.history.replaceState(null, "", "/?window=pluginPanel");
    const result = saveTextFile("spectrum.svg", "<svg/>", {
      title: "SVG", formatLabel: "SVG", extensions: ["svg"], mimeType: "image/svg+xml"
    });
    await vi.advanceTimersByTimeAsync(1_800_001);
    await expect(result).resolves.toBe("failed");
    expect(bridgeListeners.size).toBe(0);
    expect(nativeSave).not.toHaveBeenCalled();
    expect(bridgeEmit).toHaveBeenCalledWith(ANALYSIS_WINDOW_ACTION_EVENT,
      expect.objectContaining({ kind: "saveTextFile", format: "svg" }));
  });
});

describe("the note above a copied or saved picture, in lines", () => {
  const parts = ["Height = predicted equivalent nuclei (not experimental integration)", "peaks labeled est. are estimates", "GNN = non-estimated primary peaks only"];
  const text = parts.join(" · ");
  const measure = (line: string) => estimateAnnotationTextWidth(line, 9.5);
  const words = (lines: readonly string[]) => lines.join(" ").split(" ").filter((word) => word !== "·");

  it("keeps a dot inside a part, such as a method name, when the parts are handed over as a list", () => {
    const named = [parts[0]!, "method = HOSE · v2 only"];
    expect(noteLines(named, measure(named.join(" · ")) + 1)).toEqual([named.join(" · ")]);
    const lines = noteLines(named, Math.max(...named.map(measure)) + 1);
    expect(lines).toEqual(named);
  });

  it("keeps the dots between parts on one line", () => {
    expect(noteLines(text, measure(text) + 1)).toEqual([text]);
  });

  it("drops the dot where it breaks the note in two", () => {
    const first = `${parts[0]} · ${parts[1]}`;
    const lines = noteLines(text, measure(first) + 1);
    expect(lines).toEqual([first, parts[2]]);
    expect(words(lines)).toEqual(words([text]));
  });

  it("drops the dot at each break of a note in three lines, and keeps every word in order", () => {
    const lines = noteLines(text, Math.max(...parts.map(measure)) + 1);
    expect(lines).toEqual(parts);
    expect(words(lines)).toEqual(words([text]));
  });

  it("starts and ends no line with a dot, whatever the width", () => {
    for (let width = 60; width < measure(text) + 20; width += 7) {
      const lines = noteLines(text, width);
      for (const line of lines) {
        expect(line.startsWith("·"), `${width}: ${line}`).toBe(false);
        expect(line.endsWith("·"), `${width}: ${line}`).toBe(false);
        expect(line.length).toBeGreaterThan(0);
      }
      expect(words(lines), `${width}`).toEqual(words([text]));
    }
  });

  it("breaks a part wider than a line between words, after a dot where the first words fit the line before it", () => {
    const lines = noteLines(text, measure(parts[0]!) + 1);
    expect(lines[0]).toBe(parts[0]);
    expect(lines.every((line) => measure(line) <= measure(parts[0]!) + 1)).toBe(true);
    expect(words(lines)).toEqual(words([text]));
    const narrow = noteLines(`${parts[0]} · ${parts[2]}`, measure(parts[0]!) * 0.7);
    expect(narrow.some((line) => line.includes(" · "))).toBe(false);
    expect(narrow.join(" ")).toBe(words([`${parts[0]} · ${parts[2]}`]).join(" "));
  });
});
