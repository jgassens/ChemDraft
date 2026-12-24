// @vitest-environment jsdom

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LinkedFigureView } from "./LinkedFigureView";
import { copySpectrumToClipboard, exportSpectrumFigure } from "./spectrumExport";
import { sanitizeSpectrumSvg } from "./spectrumSvgSanitizer";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../window-manager/tauriEvents", () => ({ listenCurrentWindowEvent: vi.fn(async () => () => undefined) }));
vi.mock("./spectrumExport", async (importOriginal) => ({
  ...await importOriginal<typeof import("./spectrumExport")>(),
  copySpectrumToClipboard: vi.fn(), exportSpectrumFigure: vi.fn()
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | undefined;
let root: Root | undefined;

beforeEach(() => {
  vi.mocked(copySpectrumToClipboard).mockResolvedValue("none");
  vi.mocked(exportSpectrumFigure).mockResolvedValue("saved");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const proton: PluginLinkedFigureSpectrum = {
  nucleus: "1H", domain: { min: 0, max: 8 }, reversed: true,
  solvent: "CDCl₃ (predominant reference solvent; mixed corpus)",
  peaks: [
    { id: "ar", ppm: 7.26, intensity: 2, label: "7.26", atomIndices: [0, 1], confidence: "high", couplings: [{ jHz: 7.8, partnerCount: 2 }] },
    { id: "ar2", ppm: 7.18, intensity: 3, label: "7.18", atomIndices: [2], confidence: "medium", couplings: [{ jHz: 7.8, partnerCount: 1 }, { jHz: 1.4, partnerCount: 2 }] },
    { id: "ch2", ppm: 2.64, intensity: 2, label: "2.64", atomIndices: [3], confidence: "high", couplings: [{ jHz: 7.6, partnerCount: 3 }] },
    { id: "ch3", ppm: 1.23, intensity: 3, label: "1.23", atomIndices: [4], confidence: "low", couplings: [{ jHz: 7.6, partnerCount: 2 }] }
  ]
};
const carbon: PluginLinkedFigureSpectrum = {
  nucleus: "13C", domain: { min: 0, max: 200 }, reversed: true,
  comparison: { primaryLabel: "HOSE", alternativeLabel: "increment", alternativeMarker: "ᵢ" },
  peaks: [140.85, 137.56, 128.41, 127.34, 126.89, 45.12, 45.01, 21.3].map((ppm, index) => ({
    id: `c${index}`, ppm, intensity: index % 3 + 1, label: ppm.toFixed(2), atomIndices: [index],
    ...(index % 2 === 0 ? { alternativePpm: ppm + 2.35 } : {})
  }))
};
const estimates: PluginLinkedFigureSpectrum = {
  ...proton, comparison: { primaryLabel: "GNN", alternativeLabel: "HOSE" },
  peaks: proton.peaks.map((peak, index) => ({ ...peak, estimated: index % 2 === 1, alternativePpm: index === 0 ? 7.41 : undefined }))
};
const sixty: PluginLinkedFigureSpectrum = {
  nucleus: "19F", domain: { min: -180, max: -60 },
  peaks: Array.from({ length: 60 }, (_, index) => ({
    id: `f${index}`, ppm: -175 + index * 1.9, intensity: index % 4 + 1, atomIndices: [index]
  }))
};

const cases: { name: string; spectrum: PluginLinkedFigureSpectrum; both?: boolean; zoom?: number; hover?: string }[] = [
  { name: "1H with couplings", spectrum: proton },
  { name: "1H with couplings, zoomed", spectrum: proton, zoom: 6 },
  { name: "13C", spectrum: carbon },
  { name: "13C, both methods", spectrum: carbon, both: true },
  { name: "13C, both methods, zoomed", spectrum: carbon, both: true, zoom: 4 },
  { name: "rule estimates and both methods", spectrum: estimates, both: true },
  { name: "sixty 19F peaks", spectrum: sixty },
  { name: "a peak under the pointer", spectrum: proton, hover: "ch2" },
  { name: "not reversed", spectrum: { ...proton, reversed: false } }
];

/** Recorded when the export still was a copy of the figure on the screen, at 680 x 240. */
const expected = JSON.parse(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "LinkedFigureView.export.expected.json"), "utf8"
)) as Record<string, string>;

/** The whole markup, with each long trace replaced by its length and SHA-256. */
function condensed(markup: string): string {
  return markup.replace(/ d="([^"]*)"/g, (_, path: string) =>
    ` d="${path.length} characters, sha256 ${createHash("sha256").update(path).digest("hex")}"`);
}

function click(element: Element): void {
  act(() => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
}

function show(entry: typeof cases[number]): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(createElement(LinkedFigureView, {
    spectrum: entry.spectrum, defaultComparisonMode: entry.both ? "both" : "primary"
  })));
  for (let step = 0; step < (entry.zoom ?? 0); step += 1) click(container.querySelector('[aria-label="Zoom in"]')!);
  if (entry.hover) {
    const peak = container.querySelector(`[data-peak-id="${entry.hover}"]`)!;
    act(() => { peak.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
  }
}

function copied(): string {
  click([...container!.querySelectorAll("button")].find((button) => button.textContent === "Copy")!);
  return vi.mocked(copySpectrumToClipboard).mock.calls.at(-1)![0];
}

/** What the page's layout gives a figure box; jsdom itself has none. */
function figureBoxesAre(width: number): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width, height: 200 } as DOMRect);
}

describe("the copied and exported spectrum", () => {
  it.each(cases.flatMap((entry) => [300, 700, 1300].map((width) => ({ ...entry, width }))))(
    "stays as it was: $name, in a box of $width px", async (entry) => {
      figureBoxesAre(entry.width);
      show(entry);
      expect(container!.querySelector(".lf-spectrum")!.getAttribute("viewBox")).toMatch(new RegExp(`^0 0 ${entry.width} `));
      const markup = copied();
      expect(condensed(markup)).toBe(expected[entry.name]);
      expect(sanitizeSpectrumSvg(markup)).toBe(markup);
      // Every picture format of Export takes the same drawing.
      click(container!.querySelector('[aria-haspopup="menu"]')!);
      await act(async () => container!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[2].click());
      expect(vi.mocked(exportSpectrumFigure).mock.calls).toEqual([["svg", markup, entry.spectrum.nucleus]]);
    }
  );

  it("is made inside the click, and leaves nothing behind", () => {
    show(cases[0]);
    const elements = document.querySelectorAll("*").length;
    const copy = [...container!.querySelectorAll("button")].find((button) => button.textContent === "Copy")!;
    act(() => {
      copy.click();
      expect(copySpectrumToClipboard).toHaveBeenCalledOnce();
    });
    expect(document.querySelectorAll("*")).toHaveLength(elements);
    expect(document.querySelectorAll(".lf-spectrum")).toHaveLength(1);
  });
});
