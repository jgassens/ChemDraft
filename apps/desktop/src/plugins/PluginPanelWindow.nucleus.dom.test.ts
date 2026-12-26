// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_PANEL_ACTION_EVENT,
  PLUGIN_PANEL_ACTION_RESULT_EVENT,
  broadcastPluginPanelReport,
  broadcastPluginPanelStaleness,
  pluginPanelWindowId,
  type PluginPanelReportPayload
} from "./panelBridge";
import { PluginPanelWindow } from "./PluginPanelWindow";
import { OTHER_TAB_REASON } from "./pluginReportWording";
import type { NucleusSwitchView } from "./nucleusSwitchView";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => true) }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLUGIN_ID = "org.chemdraft.nmr.predictor";
const PANEL_ID = "panel.nmrPredictor.review";

let container: HTMLElement | undefined;
let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

async function mountWindow(): Promise<void> {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(PluginPanelWindow, { panelId: pluginPanelWindowId(PLUGIN_ID, PANEL_ID) }));
    await Promise.resolve();
  });
}

function payload(overrides: Partial<PluginPanelReportPayload> = {}, nucleus = "1H"): PluginPanelReportPayload {
  return {
    pluginId: PLUGIN_ID,
    panelId: PANEL_ID,
    revision: 1,
    commandId: "plugin.nmrPredictor.predictSelectedStructure",
    report: {
      title: "NMR Prediction",
      source: { objectId: "m1", sourceFingerprint: "fp" },
      sections: [
        { kind: "linkedFigure", title: `Predicted ${nucleus} NMR`, spectrum: { nucleus, domain: { min: 0, max: 10 }, reversed: true, peaks: [] } },
        { kind: "text", title: "Notices", body: "• A notice." }
      ]
    },
    ...overrides
  } as PluginPanelReportPayload;
}

const menuView = (patch: Partial<NucleusSwitchView> = {}): NucleusSwitchView =>
  ({ options: ["1H", "13C", "19F"], selected: "1H", busy: false, ...patch });

async function broadcast(next: PluginPanelReportPayload): Promise<void> {
  await act(async () => { await broadcastPluginPanelReport(next); });
}

const select = () => container!.querySelector<HTMLSelectElement>(".nucleus-menu select");

describe("PluginPanelWindow nucleus menu", () => {
  it("shows the menu from the payload in the top row of the figure, and none for an older payload without one", async () => {
    await mountWindow();
    await broadcast(payload());
    expect(select()).toBeNull();
    await broadcast(payload({ revision: 2, nucleusSwitch: menuView() }));
    expect(select()!.value).toBe("1H");
    expect([...select()!.options].map((option) => option.value)).toEqual(["1H", "13C", "19F"]);
  });

  it("lets the browser tab from the nucleus through every action, peak, setting and section, and back", async () => {
    await mountWindow();
    await broadcast(payload({
      nucleusSwitch: menuView(),
      report: {
        title: "NMR Prediction",
        sections: [
          {
            kind: "linkedFigure",
            title: "Predicted 1H NMR",
            spectrum: {
              nucleus: "1H",
              domain: { min: 0, max: 10 },
              comparison: { primaryLabel: "HOSE", alternativeLabel: "increment" },
              peaks: [
                { id: "p1", ppm: 7.2, alternativePpm: 7.3, intensity: 1, label: "7.20", atomIndices: [0] },
                { id: "p2", ppm: 2.1, intensity: 2, label: "2.10", atomIndices: [1, 2] }
              ]
            }
          },
          { kind: "table", title: "Predicted shifts", columns: ["Atom", "ppm"], rows: [["1", "7.20"]] },
          { kind: "text", title: "Notices", body: "• A notice." },
          { kind: "text", title: "Reference database", body: "Reference data." }
        ]
      }
    }));
    const stops = [...container!.querySelectorAll<HTMLElement | SVGElement>('select, button, .lf-peak[tabindex="0"]')]
      .filter((element) => !element.matches(":disabled") && !element.closest("[hidden], [inert]"));
    const start = stops.indexOf(select()!);
    expect(start).toBeGreaterThanOrEqual(0);
    const fromNucleus = stops.slice(start);
    const name = (element: HTMLElement | SVGElement): string | null | undefined =>
      element === select() ? "Nucleus"
        : element.classList.contains("lf-peak") ? `Peak ${element.getAttribute("data-peak-id")}`
          : element.classList.contains("nmr-fold-toggle") ? element.querySelector(".nmr-fold-title")?.textContent
            : element.getAttribute("aria-label") ?? element.textContent;
    expect(fromNucleus.map(name)).toEqual([
      "Nucleus", "Copy", "Export", "Full size", "Peak p1", "Peak p2",
      "Field strength", "Values", "Zoom out", "Zoom in",
      "Shifts", "Notices", "How it was predicted", "Data and credits"
    ]);
    const send = (target: HTMLElement | SVGElement, shiftKey = false): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
    };
    // jsdom does not move focus on Tab, so each uncanceled event is followed here by the browser's destination.
    fromNucleus[0]!.focus();
    for (let index = 0; index < fromNucleus.length - 1; index++) {
      expect(send(fromNucleus[index]!).defaultPrevented).toBe(false);
      await act(async () => fromNucleus[index + 1]!.focus());
    }
    for (let index = fromNucleus.length - 1; index > 0; index--) {
      expect(send(fromNucleus[index]!, true).defaultPrevented).toBe(false);
      await act(async () => fromNucleus[index - 1]!.focus());
    }
    expect(send(fromNucleus[0]!, true).defaultPrevented).toBe(false);
    // At the two ends the panel takes Tab itself and goes to the other end.
    const first = stops[0]!;
    const last = stops[stops.length - 1]!;
    await act(async () => last.focus());
    let wrapped!: KeyboardEvent;
    await act(async () => { wrapped = send(last); });
    expect(wrapped.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    await act(async () => { wrapped = send(first, true); });
    expect(wrapped.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it("keeps Full size traversal on visible controls and makes the covered report inert", async () => {
    await mountWindow();
    await broadcast(payload({ nucleusSwitch: menuView() }));
    const report = container!.querySelector<HTMLElement>(".plugin-panel-content")!;
    const titleBar = container!.querySelector<HTMLElement>(".plugin-panel-window-title")!;
    const fullSize = [...container!.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Full size")!;
    await act(async () => fullSize.click());

    const region = document.querySelector<HTMLElement>(".lf-modal")!;
    expect(report.hasAttribute("inert")).toBe(true);
    expect(titleBar.hasAttribute("inert")).toBe(false);
    expect(region.hasAttribute("inert")).toBe(false);
    const coveredHeadings = [...report.querySelectorAll<HTMLElement>(".nmr-fold-toggle")];
    expect(coveredHeadings.length).toBeGreaterThan(0);
    expect(coveredHeadings.every((heading) => heading.closest("[inert]") === report)).toBe(true);

    const stops = [...document.body.querySelectorAll<HTMLElement | SVGElement>('select, button, .lf-peak[tabindex="0"]')]
      .filter((element) => !element.matches(":disabled") && !element.closest("[hidden], [inert]"));
    const nucleus = region.querySelector<HTMLSelectElement>(".nucleus-menu select")!;
    const runAgain = titleBar.querySelector<HTMLButtonElement>(".plugin-panel-run-again")!;
    expect(stops[stops.indexOf(nucleus) - 1]).toBe(runAgain);
    const send = (target: HTMLElement | SVGElement, shiftKey = false): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
    };
    // jsdom does not move focus on Tab; uncanceled events are left to the browser.
    expect(send(nucleus, true).defaultPrevented).toBe(false);
    const first = stops[0]!;
    const last = stops[stops.length - 1]!;
    expect(send(first).defaultPrevented).toBe(false);
    expect(send(last, true).defaultPrevented).toBe(false);
    // At the two ends the panel takes Tab itself and goes to the other end, never to a covered control.
    for (const [from, shiftKey, to] of [[last, false, first], [first, true, last]] as const) {
      await act(async () => from.focus());
      expect(document.activeElement).toBe(from);
      let wrapped!: KeyboardEvent;
      await act(async () => { wrapped = send(from, shiftKey); });
      expect(wrapped.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(to);
      expect(document.activeElement!.closest("[hidden], [inert]")).toBeNull();
    }
    for (const end of [first, last]) {
      expect(end.matches('select, button, .lf-peak[tabindex="0"]')).toBe(true);
      expect(titleBar.contains(end) || region.contains(end)).toBe(true);
      expect(getComputedStyle(end).display).not.toBe("none");
      expect(getComputedStyle(end).visibility).not.toBe("hidden");
    }

    await act(async () => region.querySelector<HTMLButtonElement>(".lf-modal-close")!.click());
    expect(report.hasAttribute("inert")).toBe(false);
    const restoredFullSize = [...report.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Full size")!;
    expect(document.activeElement).toBe(restoredFullSize);
  });

  it("removes the covered report inert when a new report replaces Full size", async () => {
    await mountWindow();
    await broadcast(payload({ nucleusSwitch: menuView() }));
    const report = container!.querySelector<HTMLElement>(".plugin-panel-content")!;
    await act(async () => [...container!.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Full size")!.click());
    expect(report.hasAttribute("inert")).toBe(true);

    await broadcast(payload({
      revision: 2,
      report: { title: "NMR Prediction", sections: [{ kind: "text", title: "New report", body: "Replacement." }] }
    }));
    expect(document.querySelector(".lf-modal")).toBeNull();
    expect(report.hasAttribute("inert")).toBe(false);
    expect(report.textContent).toContain("Replacement.");
  });

  it("ignores a malformed menu and still shows the report", async () => {
    await mountWindow();
    await broadcast(payload({ nucleusSwitch: { options: ["1H", "nope"], selected: "1H", busy: false } as never }));
    expect(select()).toBeNull();
    expect(container!.textContent).toContain("Predicted 1H NMR");
    await broadcast(payload({ revision: 2, nucleusSwitch: "bad" as never }));
    expect(select()).toBeNull();
  });

  it("asks the document window by panel, nucleus and the report's number, and shows its refusal", async () => {
    await mountWindow();
    await broadcast(payload({ nucleusSwitch: menuView() }));
    const seen: unknown[] = [];
    const onAction = (event: Event) => {
      const { id, request } = (event as CustomEvent<{ id: string; request: unknown }>).detail;
      seen.push(request);
      window.dispatchEvent(new CustomEvent(PLUGIN_PANEL_ACTION_RESULT_EVENT, { detail: { id, result: { ok: false, reason: "This panel is no longer open." } } }));
    };
    window.addEventListener(PLUGIN_PANEL_ACTION_EVENT, onAction);
    try {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select()!, "19F");
        select()!.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(seen).toEqual([
        { panelId: PANEL_ID, sectionId: "nucleus-switch", control: "select", controlId: "nucleus", selected: "19F", reportRevision: 1 }
      ]);
      expect(container!.querySelector('[role="alert"]')!.textContent).toBe("This panel is no longer open.");
      expect(select()!.value).toBe("1H");
    } finally {
      window.removeEventListener(PLUGIN_PANEL_ACTION_EVENT, onAction);
    }
  });

  it("keeps the old spectrum and the menu through a switch, and takes the new spectrum when it comes", async () => {
    await mountWindow();
    await broadcast(payload({ nucleusSwitch: menuView() }));
    select()!.focus();
    await broadcast(payload({ revision: 2, reportRevision: 1, nucleusSwitch: menuView({ selected: "19F", busy: true }) }));
    expect(container!.querySelector(".nmr-figure h4")!.textContent).toBe("Predicted 1H NMR");
    expect(select()!.value).toBe("19F");
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toContain("Predicting");
    await broadcast(payload({ revision: 3, nucleusSwitch: menuView({ selected: "19F" }) }, "19F"));
    expect(container!.querySelector(".nmr-figure h4")!.textContent).toBe("Predicted 19F NMR");
    expect(container!.querySelector('.nucleus-menu [role="status"]')!.textContent).toBe("");
    expect(document.activeElement).toBe(select());
  });

  it("sends the number at which the shown report first appeared, not that of a later menu change", async () => {
    await mountWindow();
    await broadcast(payload({ revision: 4, reportRevision: 4, nucleusSwitch: menuView() }));
    await broadcast(payload({ revision: 9, reportRevision: 4, nucleusSwitch: menuView({ hydrogens: [[2, 1]] }) }));
    const seen: { reportRevision?: number }[] = [];
    const onAction = (event: Event) => {
      const { id, request } = (event as CustomEvent<{ id: string; request: { reportRevision?: number } }>).detail;
      seen.push(request);
      window.dispatchEvent(new CustomEvent(PLUGIN_PANEL_ACTION_RESULT_EVENT, { detail: { id, result: { ok: true } } }));
    };
    window.addEventListener(PLUGIN_PANEL_ACTION_EVENT, onAction);
    try {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select()!, "13C");
        select()!.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(seen.map((request) => request.reportRevision)).toEqual([4]);
    } finally {
      window.removeEventListener(PLUGIN_PANEL_ACTION_EVENT, onAction);
    }
  });

  it("shows a failure line from the payload and clears it with the next payload", async () => {
    await mountWindow();
    await broadcast(payload({ nucleusSwitch: menuView({ error: "No model for fluorine." }) }));
    expect(container!.querySelector('[role="alert"]')!.textContent).toBe("No model for fluorine.");
    await broadcast(payload({ revision: 2, reportRevision: 1, nucleusSwitch: menuView() }));
    expect(container!.querySelector('[role="alert"]')).toBeNull();
  });

  it("says the other tab's advice once: in the box only where no line over the report says it", async () => {
    await mountWindow();
    const alert = () => container!.querySelector('[role="alert"]')?.textContent;
    const line = () => container!.querySelector('[data-testid="plugin-panel-stale"]')?.textContent;
    const stale = (verdict: boolean) => act(async () => {
      await broadcastPluginPanelStaleness({ pluginId: PLUGIN_ID, panelId: PANEL_ID, stale: verdict, revision: 1 });
    });
    const refused = menuView({ otherTab: true, error: OTHER_TAB_REASON, errorNumber: 1 });
    await broadcast(payload({ nucleusSwitch: refused }));
    expect([line(), alert()]).toEqual([undefined, OTHER_TAB_REASON]);
    await stale(true);
    expect([line(), alert()]).toEqual([OTHER_TAB_REASON, undefined]);
    await stale(false);
    expect([line(), alert()]).toEqual([undefined, OTHER_TAB_REASON]);
    // Any other problem stays in the box under the same line.
    await stale(true);
    await broadcast(payload({ revision: 2, reportRevision: 1, nucleusSwitch: menuView({ otherTab: true, error: "No model for fluorine." }) }));
    await act(async () => { await broadcastPluginPanelStaleness({ pluginId: PLUGIN_ID, panelId: PANEL_ID, stale: true, revision: 2 }); });
    expect([line(), alert()]).toEqual([OTHER_TAB_REASON, "No model for fluorine."]);
  });

  it.each([
    ["the line's own advice", OTHER_TAB_REASON, undefined],
    ["another refusal", "This panel is no longer open.", "This panel is no longer open."]
  ])("under the other tab's line, a choice refused with %s", async (_name, reason, box) => {
    await mountWindow();
    await broadcast(payload({ nucleusSwitch: menuView({ otherTab: true }) }));
    await act(async () => { await broadcastPluginPanelStaleness({ pluginId: PLUGIN_ID, panelId: PANEL_ID, stale: true, revision: 1 }); });
    const onAction = (event: Event) => {
      const { id } = (event as CustomEvent<{ id: string }>).detail;
      window.dispatchEvent(new CustomEvent(PLUGIN_PANEL_ACTION_RESULT_EVENT, { detail: { id, result: { ok: false, reason } } }));
    };
    window.addEventListener(PLUGIN_PANEL_ACTION_EVENT, onAction);
    try {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select()!, "19F");
        select()!.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(container!.querySelector('[role="alert"]')?.textContent).toBe(box);
      expect(select()!.value).toBe("1H");
    } finally {
      window.removeEventListener(PLUGIN_PANEL_ACTION_EVENT, onAction);
    }
  });

  it("keeps its place and its verdict on the report's age when only the menu changes", async () => {
    await mountWindow();
    await broadcast(payload({ nucleusSwitch: menuView() }));
    await act(async () => { await broadcastPluginPanelStaleness({ pluginId: PLUGIN_ID, panelId: PANEL_ID, stale: true, revision: 1 }); });
    expect(container!.querySelector('[data-testid="plugin-panel-stale"]')).not.toBeNull();
    const content = container!.querySelector<HTMLElement>(".plugin-panel-content")!;
    content.scrollTop = 120;
    await broadcast(payload({ revision: 2, reportRevision: 1, nucleusSwitch: menuView({ selected: "13C", busy: true }) }));
    expect(container!.querySelector('[data-testid="plugin-panel-stale"]')).not.toBeNull();
    expect(content.scrollTop).toBe(120);
    // A new report is new content: the verdict waits for its own revision, and the window starts at the top.
    await broadcast(payload({ revision: 3, nucleusSwitch: menuView({ selected: "13C" }) }, "13C"));
    expect(container!.querySelector('[data-testid="plugin-panel-stale"]')).toBeNull();
    expect(content.scrollTop).toBe(0);
  });

  it("keeps the menu and its focus when the new report has other sections before its figure", async () => {
    const report = (nucleus: string, before: number): PluginPanelReportPayload["report"] => {
      const { report: base } = payload({}, nucleus);
      return { ...base, sections: [...Array.from({ length: before }, (_, index) => ({ kind: "text" as const, title: `Before ${index}`, body: "Text." })), ...base.sections] };
    };
    await mountWindow();
    await broadcast(payload({ report: report("1H", 4), nucleusSwitch: menuView() }));
    const menu = select()!;
    menu.focus();
    await broadcast(payload({ revision: 2, reportRevision: 1, report: report("1H", 4), nucleusSwitch: menuView({ selected: "13C", busy: true }) }));
    await broadcast(payload({ revision: 3, report: report("13C", 2), nucleusSwitch: menuView({ selected: "13C" }) }));
    expect(container!.querySelector(".nmr-figure h4")!.textContent).toBe("Predicted 13C NMR");
    expect(select()).toBe(menu);
    expect(document.activeElement).toBe(menu);
  });

  it("writes the hydrogens the document window counted on the figure's letters", async () => {
    const withStructure = payload({}, "13C");
    const [figure, ...rest] = withStructure.report.sections;
    const structure = {
      atoms: [{ index: 0, x: 0, y: 0, element: "C" }, { index: 1, x: 40, y: 0, element: "C" }, { index: 2, x: 60, y: 34, element: "O" }],
      bonds: [{ from: 0, to: 1, order: 1 }, { from: 1, to: 2, order: 1 }]
    };
    const report = { ...withStructure.report, sections: [{ ...figure, structure } as typeof figure, ...rest] };
    const letters = () => [...container!.querySelectorAll(".lf-atom-label")].map((node) => node.textContent).join("");
    await mountWindow();
    await broadcast({ ...withStructure, report, nucleusSwitch: menuView({ selected: "13C" }) });
    expect(letters()).toBe("O");
    await broadcast({ ...withStructure, revision: 2, report, nucleusSwitch: menuView({ selected: "13C", hydrogens: [[2, 1]] }) });
    expect(letters()).toMatch(/^(OH|HO)$/);
  });
});
