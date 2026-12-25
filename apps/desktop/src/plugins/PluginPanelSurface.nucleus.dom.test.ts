// @vitest-environment jsdom

import type { PluginPanelReport } from "@chemdraft/plugin-api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PluginPanelSurface, type PluginPanelSurfaceProps } from "./PluginPanelSurface";
import { OTHER_TAB_REASON } from "./pluginReportWording";
import type { NucleusSwitchView } from "./nucleusSwitchView";
import type { OpenPluginPanel } from "./types";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const figureReport = (nucleus: string, title = `Predicted ${nucleus} NMR`): PluginPanelReport => ({
  title: "NMR Prediction",
  sections: [
    { kind: "linkedFigure", title, spectrum: { nucleus, domain: { min: 0, max: 10 }, reversed: true, peaks: [] } },
    { kind: "text", title: "Notices", body: "• One notice." }
  ]
} as unknown as PluginPanelReport);

const panel = (report: PluginPanelReport): OpenPluginPanel => ({
  pluginId: "org.chemdraft.nmr.predictor",
  panelId: "panel.nmrPredictor.review",
  title: "NMR Prediction",
  commandId: "plugin.nmrPredictor.predictSelectedStructure",
  openedAt: "2026-12-24T00:00:00.000Z",
  report
});

const view = (patch: Partial<NucleusSwitchView> = {}): NucleusSwitchView =>
  ({ options: ["1H", "13C", "19F"], selected: "1H", busy: false, ...patch });

function render(props: Partial<PluginPanelSurfaceProps>): void {
  container ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(container);
  act(() => root!.render(createElement(PluginPanelSurface, {
    openPanel: undefined, diagnosticsOpen: false, plugins: [], diagnostics: [],
    onClose: vi.fn(), onCloseDiagnostics: vi.fn(), onRunAgain: vi.fn(), ...props
  })));
}

describe("PluginPanelSurface nucleus menu", () => {
  it("puts the menu in the top row of the figure, and none without a view", () => {
    render({ openPanel: panel(figureReport("1H")) });
    expect(container!.querySelector(".nucleus-menu")).toBeNull();
    render({ openPanel: panel(figureReport("1H")), nucleusSwitch: view() });
    const menu = container!.querySelector(".nucleus-menu")!;
    // In the NMR window's look the menu is the title of the figure's top row, in place of the nucleus name.
    const figure = container!.querySelector(".nmr-figure")!;
    expect(figure.contains(menu)).toBe(true);
    expect(menu.closest(".nmr-top-row")).not.toBeNull();
    expect(container!.querySelector(".nmr-nucleus-name")).toBeNull();
  });

  it("says the other tab's advice once: in the box only where no line over the report says it", () => {
    const shown = panel(figureReport("1H"));
    const refused = view({ otherTab: true, error: OTHER_TAB_REASON, errorNumber: 1 });
    const alert = () => container!.querySelector('[role="alert"]')?.textContent;
    const line = () => container!.querySelector('[data-testid="plugin-panel-stale"]')?.textContent;
    render({ openPanel: shown, nucleusSwitch: refused });
    expect([line(), alert()]).toEqual([undefined, OTHER_TAB_REASON]);
    render({ openPanel: shown, nucleusSwitch: refused, stale: true });
    expect([line(), alert()]).toEqual([OTHER_TAB_REASON, undefined]);
    // Any other problem stays in the box under the same line.
    render({ openPanel: shown, nucleusSwitch: view({ otherTab: true, error: "No model for fluorine." }), stale: true });
    expect([line(), alert()]).toEqual([OTHER_TAB_REASON, "No model for fluorine."]);
  });

  it("drops a choice still waiting for the arrow keys to rest when the panel shows another report", async () => {
    vi.useFakeTimers();
    const requests: unknown[] = [];
    const onAction = (event: Event) => { requests.push((event as CustomEvent<{ request: unknown }>).detail.request); };
    window.addEventListener("chemdraft://plugin-panel-action", onAction);
    try {
      const report = figureReport("1H");
      const step = (value: string) => act(() => {
        const select = container!.querySelector("select")!;
        select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      render({ openPanel: panel(report), nucleusSwitch: view() });
      step("13C");
      // The prediction of another molecule arrives before the keys have rested.
      render({ openPanel: panel(figureReport("1H")), nucleusSwitch: view() });
      expect(container!.querySelector("select")!.value).toBe("1H");
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(requests).toEqual([]);
      // News about the menu alone drops nothing.
      const same = panel(figureReport("1H"));
      render({ openPanel: same, nucleusSwitch: view() });
      step("13C");
      render({ openPanel: same, nucleusSwitch: view({ hydrogens: [[2, 1]] }) });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(requests).toHaveLength(1);
    } finally {
      window.removeEventListener("chemdraft://plugin-panel-action", onAction);
      vi.useRealTimers();
    }
  });

  it("sends only the panel and the nucleus over the panel bridge, never a command id", async () => {
    const requests: unknown[] = [];
    const onAction = (event: Event) => {
      const { id, request } = (event as CustomEvent<{ id: string; request: unknown }>).detail;
      requests.push(request);
      window.dispatchEvent(new CustomEvent("chemdraft://plugin-panel-action-result", { detail: { id, result: { ok: true } } }));
    };
    window.addEventListener("chemdraft://plugin-panel-action", onAction);
    try {
      render({ openPanel: panel(figureReport("1H")), nucleusSwitch: view() });
      const select = container!.querySelector("select")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "19F");
        select.dispatchEvent(new Event("change", { bubbles: true }));
        await Promise.resolve();
      });
      expect(requests).toEqual([
        { panelId: "panel.nmrPredictor.review", sectionId: "nucleus-switch", control: "select", controlId: "nucleus", selected: "19F" }
      ]);
    } finally {
      window.removeEventListener("chemdraft://plugin-panel-action", onAction);
    }
  });

  it("sends the number the document window gave the report it draws", async () => {
    const requests: { reportRevision?: number }[] = [];
    const onAction = (event: Event) => {
      const { id, request } = (event as CustomEvent<{ id: string; request: { reportRevision?: number } }>).detail;
      requests.push(request);
      window.dispatchEvent(new CustomEvent("chemdraft://plugin-panel-action-result", { detail: { id, result: { ok: true } } }));
    };
    window.addEventListener("chemdraft://plugin-panel-action", onAction);
    try {
      render({ openPanel: panel(figureReport("1H")), nucleusSwitch: view(), reportRevision: 12 });
      const select = container!.querySelector("select")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "19F");
        select.dispatchEvent(new Event("change", { bubbles: true }));
        await Promise.resolve();
      });
      expect(requests.map((request) => request.reportRevision)).toEqual([12]);
    } finally {
      window.removeEventListener("chemdraft://plugin-panel-action", onAction);
    }
  });

  it("shows a refusal from the document window, then goes back to the shown nucleus", async () => {
    const onAction = (event: Event) => {
      const { id } = (event as CustomEvent<{ id: string }>).detail;
      window.dispatchEvent(new CustomEvent("chemdraft://plugin-panel-action-result", { detail: { id, result: { ok: false, reason: "This panel is no longer open." } } }));
    };
    window.addEventListener("chemdraft://plugin-panel-action", onAction);
    try {
      render({ openPanel: panel(figureReport("1H")), nucleusSwitch: view() });
      const select = container!.querySelector("select")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "13C");
        select.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(container!.querySelector('[role="alert"]')!.textContent).toBe("This panel is no longer open.");
      expect(select.value).toBe("1H");
    } finally {
      window.removeEventListener("chemdraft://plugin-panel-action", onAction);
    }
  });

  it("keeps the old spectrum, the menu and its focus while busy, then takes the new spectrum with its open section", () => {
    render({ openPanel: panel(figureReport("1H")), nucleusSwitch: view() });
    const select = container!.querySelector("select")!;
    select.focus();
    const opened = () => container!.querySelector<HTMLButtonElement>(".nmr-fold-toggle");
    expect(opened()?.getAttribute("aria-expanded")).toBe("false");
    act(() => opened()!.click());
    expect(opened()!.getAttribute("aria-expanded")).toBe("true");
    select.focus();
    render({ openPanel: panel(figureReport("1H")), nucleusSwitch: view({ selected: "19F", busy: true }) });
    expect(container!.querySelector(".nmr-figure h4")!.textContent).toBe("Predicted 1H NMR");
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toContain("Predicting");
    render({ openPanel: panel(figureReport("19F")), nucleusSwitch: view({ selected: "19F" }) });
    expect(container!.querySelector(".nmr-figure h4")!.textContent).toBe("Predicted 19F NMR");
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toBe("");
    expect(document.activeElement).toBe(container!.querySelector("select"));
    expect(opened()!.getAttribute("aria-expanded")).toBe("true");
    expect(container!.querySelector("select")).toBe(select);
  });

  it("keeps the menu, its focus and the field when the new report has other sections before its figure", () => {
    // 2-butanol: the ¹H report has two sections before the figure that the ¹³C report does not have.
    const report = (nucleus: string, before: number): PluginPanelReport => ({
      title: "NMR Prediction",
      sections: [
        ...Array.from({ length: before }, (_, index) => ({ kind: "text", title: `Before ${index}`, body: "Text." })),
        { kind: "linkedFigure", title: `Predicted ${nucleus} NMR`, spectrum: { nucleus, domain: { min: 0, max: 10 }, reversed: true, peaks: [] } }
      ]
    } as unknown as PluginPanelReport);
    render({ openPanel: panel(report("1H", 4)), nucleusSwitch: view() });
    const select = container!.querySelector<HTMLSelectElement>(".nucleus-menu select")!;
    const field = container!.querySelector<HTMLSelectElement>('select[aria-label="Field strength"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(field, "600");
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
    select.focus();
    render({ openPanel: panel(report("1H", 4)), nucleusSwitch: view({ selected: "13C", busy: true }) });
    render({ openPanel: panel(report("13C", 2)), nucleusSwitch: view({ selected: "13C" }) });
    expect(container!.querySelector(".nmr-figure h4")!.textContent).toBe("Predicted 13C NMR");
    expect(container!.querySelector(".nucleus-menu select")).toBe(select);
    expect(document.activeElement).toBe(select);
    expect(container!.querySelector<HTMLSelectElement>('select[aria-label="Field strength"]')!.value).toBe("600");
  });

  it("keeps the spectrum's caption open when the same panel switches nucleus", () => {
    const withCaption = (nucleus: string): PluginPanelReport => ({
      title: "NMR Prediction",
      sections: [{ kind: "linkedFigure", title: `Predicted ${nucleus} NMR`, caption: `Caption of ${nucleus}.`,
        spectrum: { nucleus, domain: { min: 0, max: 10 }, reversed: true, peaks: [] } }]
    } as unknown as PluginPanelReport);
    render({ openPanel: panel(withCaption("1H")), nucleusSwitch: view() });
    // The caption is a block of "How it was predicted"; that section stays open across a nucleus switch.
    const toggle = () => [...container!.querySelectorAll<HTMLButtonElement>(".nmr-fold-toggle")]
      .find((button) => button.textContent?.includes("How it was predicted"))!;
    act(() => toggle().click());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    render({ openPanel: panel(withCaption("19F")), nucleusSwitch: view({ selected: "19F" }) });
    expect(container!.textContent).toContain("Caption of 19F.");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps the field and the shift comparison the reader chose when the nucleus changes, where the new spectrum has a comparison", () => {
    const peaks = (alternative: boolean) => [{ id: "p1", ppm: 3, intensity: 1, atomIndices: [], ...(alternative ? { alternativePpm: 3.2 } : {}) }];
    const report = (nucleus: string, alternative: boolean): PluginPanelReport => ({
      title: "NMR Prediction",
      sections: [{ kind: "linkedFigure", title: `Predicted ${nucleus} NMR`,
        spectrum: { nucleus, domain: { min: 0, max: 10 }, reversed: true, peaks: peaks(alternative),
          comparison: { primaryLabel: "GNN", alternativeLabel: "HOSE lookup" } } }]
    } as unknown as PluginPanelReport);
    const comparison = () => container!.querySelector<HTMLSelectElement>('select[aria-label="Values"]')!;
    const field = () => container!.querySelector<HTMLSelectElement>('select[aria-label="Field strength"]')!;
    const set = (element: HTMLSelectElement, value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
    render({ openPanel: panel(report("1H", true)), nucleusSwitch: view() });
    set(comparison(), "both");
    set(field(), field().options[field().options.length - 1]!.value);
    const chosenField = field().value;
    expect(comparison().value).toBe("both");
    render({ openPanel: panel(report("13C", true)), nucleusSwitch: view({ selected: "13C" }) });
    expect(comparison().value).toBe("both");
    expect(field().value).toBe(chosenField);
    // A spectrum with nothing to compare shows the primary alone, as it always did.
    render({ openPanel: panel(report("19F", false)), nucleusSwitch: view({ selected: "19F" }) });
    expect(comparison().value).toBe("primary");
    expect(comparison().disabled).toBe(true);
  });
});
