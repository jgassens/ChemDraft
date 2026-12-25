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
