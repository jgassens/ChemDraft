// @vitest-environment jsdom

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { estimateAnnotationTextWidth } from "@chemdraft/layout-engine";
import type { PluginLinkedFigureSpectrum } from "@chemdraft/plugin-api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LinkedFigureView } from "./LinkedFigureView";
import { copySpectrumToClipboard, exportSpectrumFigure } from "./spectrumExport";
import * as spectrumExport from "./spectrumExport";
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

/** Recorded when the export still was a copy of the figure on the screen, at 680 x 240. The one whose note is wider than
 * the picture has it on two lines since, and is taller by that line. */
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

  /** A tight cluster of ordinary peaks takes every label row, so low estimated peaks in it get no label. */
  const crowded = (estimatedPpms: number[], filler = 80): PluginLinkedFigureSpectrum => ({
    nucleus: "1H", domain: { min: 0, max: 10 }, reversed: true,
    peaks: [
      ...Array.from({ length: filler }, (_, k) => ({
        id: `p${k}`, ppm: 1 + k * 0.02, intensity: 3, atomIndices: [k]
      })),
      ...estimatedPpms.map((ppm, k) => ({
        id: `e${k}`, ppm, intensity: 1, atomIndices: [filler + k], estimated: true as const
      }))
    ]
  });
  const exportNotes = (spectrum: PluginLinkedFigureSpectrum): { notes: Element[]; svg: Document } => {
    figureBoxesAre(700);
    show({ name: "crowded", spectrum });
    const svg = new DOMParser().parseFromString(copied(), "image/svg+xml");
    return { notes: [...svg.querySelectorAll(".lf-spectrum-note")], svg };
  };

  it("names the estimated peaks the copied picture leaves without a label", () => {
    const { notes, svg } = exportNotes(crowded([1.311, 1.512]));
    const labeled = [...svg.querySelectorAll(".lf-peak-label")].map((label) => label.textContent);
    expect(labeled).not.toContain("1.31 est.");
    expect(labeled).not.toContain("1.51 est.");
    expect(notes).toHaveLength(2);
    expect(notes[1].textContent).toBe("· estimated, not labeled: 1.31, 1.51 ppm");
    // The second line sits below the first and above every label.
    const lineY = Number(notes[1].getAttribute("y"));
    expect(lineY).toBeGreaterThan(Number(notes[0].getAttribute("y")));
    for (const box of svg.querySelectorAll(".lf-label-background")) expect(Number(box.getAttribute("y"))).toBeGreaterThan(lineY + 2);
    // It fits the picture's width.
    expect(estimateAnnotationTextWidth(notes[1].textContent!, 9.5) + Number(notes[1].getAttribute("x"))).toBeLessThan(680);
  });

  it("counts the left-out estimated peaks when there are more than six", () => {
    const { notes, svg } = exportNotes(crowded([1.311, 1.321, 1.331, 1.341, 1.351, 1.361, 1.371, 1.381]));
    const left = 8 - [...svg.querySelectorAll(".lf-peak-label.is-estimated")].length;
    expect(left).toBeGreaterThan(6);
    expect(notes[1].textContent).toBe(`· ${left} estimated peaks not labeled`);
  });

  it("sets a note wider than the picture on a second line, with every word, and makes the picture taller by it", () => {
    // 2-butanol's proton spectrum: estimates beside GNN values.
    const butanol: PluginLinkedFigureSpectrum = {
      nucleus: "1H", domain: { min: 0, max: 5 }, reversed: true, comparison: { primaryLabel: "GNN", alternativeLabel: "HOSE lookup" },
      peaks: [0.95, 1.15, 1.32, 1.52, 3.64, 4.2].map((ppm, index) => ({
        id: `p${index}`, ppm, intensity: 1, label: ppm.toFixed(2), atomIndices: [index], ...(index % 3 === 2 ? { estimated: true as const } : {})
      }))
    };
    const { notes, svg } = exportNotes(butanol);
    expect(notes.map((note) => note.textContent)).toEqual([
      "Height = predicted equivalent nuclei (not experimental integration) · peaks labeled est. are estimates", "GNN = non-estimated primary peaks only"
    ]);
    for (const note of notes) expect(Number(note.getAttribute("x")) + estimateAnnotationTextWidth(note.textContent!, 9.5)).toBeLessThanOrEqual(680 - 18);
    const root = svg.documentElement;
    expect(root.getAttribute("viewBox")).toBe("0 -11 680 251");
    expect(root.getAttribute("height")).toBe("251");
    // White behind all of it.
    const page = root.querySelector("rect")!;
    expect(["x", "y", "width", "height"].map((name) => page.getAttribute(name))).toEqual(["0", "-11", "100%", "100%"]);
    // Both lines are inside the picture and above everything else.
    expect(notes.map((note) => Number(note.getAttribute("y")))).toEqual([0, 11]);
    for (const box of svg.querySelectorAll(".lf-label-background")) expect(Number(box.getAttribute("y"))).toBeGreaterThan(11 + 2);
  });

  it("keeps the line about estimates without a label below a note of two lines", () => {
    const { notes } = exportNotes({ ...crowded([1.311, 1.512]), comparison: { primaryLabel: "GNN", alternativeLabel: "HOSE lookup" } });
    expect(notes.map((note) => [note.textContent, Number(note.getAttribute("y"))])).toEqual([
      ["Height = predicted equivalent nuclei (not experimental integration) · peaks labeled est. are estimates", 0],
      ["GNN = non-estimated primary peaks only", 11], ["· estimated, not labeled: 1.31, 1.51 ppm", 22]
    ]);
  });

  it("adds no second line when every estimated peak has its label", () => {
    const { notes } = exportNotes(crowded([5.5]));
    expect(notes).toHaveLength(1);
  });

  it("announces copy and export failures and a canceled save", async () => {
    show(cases[0]);
    await act(async () => { copied(); });
    expect(container!.querySelector('[aria-live="polite"]')?.textContent).toBe("Copy failed");
    expect(container!.querySelector('[aria-live="polite"]')?.closest("button")).toBeNull();
    vi.mocked(exportSpectrumFigure).mockResolvedValueOnce("failed").mockResolvedValueOnce("cancelled");
    const exportPng = async () => {
      click(container!.querySelector('[aria-haspopup="menu"]')!);
      await act(async () => container!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1].click());
    };
    await exportPng();
    expect(container!.textContent).toContain("Spectrum export failed.");
    await exportPng();
    expect(container!.textContent).toContain("Export canceled.");
    expect(container!.textContent).not.toContain("Spectrum export failed.");
  });

  it("keeps the newest copy result when an earlier copy finishes late", async () => {
    let finishFirst!: (result: "image" | "none") => void;
    let finishSecond!: (result: "image" | "none") => void;
    vi.mocked(copySpectrumToClipboard)
      .mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { finishSecond = resolve; }));
    show(cases[0]);
    const button = [...container!.querySelectorAll("button")].find((item) => item.textContent === "Copy")!;
    click(button);
    click(button);
    await act(async () => finishSecond("image"));
    expect(button.textContent).toBe("Copied");
    await act(async () => finishFirst("none"));
    expect(button.textContent).toBe("Copied");
  });

  it("announces repeated failures and catches SVG errors after a successful copy", async () => {
    vi.mocked(copySpectrumToClipboard).mockResolvedValueOnce("image");
    show(cases[0]);
    const button = [...container!.querySelectorAll("button")].find((item) => item.textContent === "Copy")!;
    const live = container!.querySelector('[aria-live="polite"]')!;
    await act(async () => button.click());
    expect(button.textContent).toBe("Copied");
    vi.spyOn(spectrumExport, "standaloneSpectrumSvg").mockImplementation(() => { throw new Error("SVG error"); });
    await act(async () => button.click());
    expect(button.textContent).toBe("Copy failed");
    const firstAnnouncement = live.firstChild;
    await act(async () => button.click());
    expect(live.textContent).toBe("Copy failed");
    expect(live.firstChild).not.toBe(firstAnnouncement);
  });

  it("announces two failures that land in one render as two announcements", () => {
    show(cases[0]);
    // The drawing fails before it renders anything, so a click's reset and its failure land in one render.
    const createElement = vi.spyOn(document, "createElement");
    const failDrawing = (): void => { createElement.mockImplementationOnce(() => { throw new Error("drawing error"); }); };
    const button = [...container!.querySelectorAll("button")].find((item) => item.textContent === "Copy")!;
    const live = container!.querySelector('[aria-live="polite"]')!;
    failDrawing();
    act(() => button.click());
    expect(button.textContent).toBe("Copy failed");
    const first = live.firstChild;
    expect(live.textContent).toBe("Copy failed");
    failDrawing();
    act(() => button.click());
    expect(live.textContent).toBe("Copy failed");
    const second = live.firstChild;
    expect(second).not.toBe(first);
    failDrawing();
    failDrawing();
    act(() => { button.click(); button.click(); });
    expect(live.textContent).toBe("Copy failed");
    expect(live.firstChild).not.toBe(second);
    expect(button.textContent).toBe("Copy failed");
    expect(copySpectrumToClipboard).not.toHaveBeenCalled();
  });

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
