// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PLUGIN_PANEL_ACTION_EVENT,
  PLUGIN_PANEL_REPORT_EVENT,
  listenForPluginPanelActions,
  listenForPluginPanelReports,
  requestPluginPanelNucleusSwitch,
  type PluginPanelReportPayload
} from "./panelBridge";

const invoke = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../window-manager/tauriEvents", async (importOriginal) => ({
  ...await importOriginal<typeof import("../window-manager/tauriEvents")>(),
  listenTauriEvent: async () => () => undefined
}));

afterEach(() => {
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  invoke.mockClear();
});

const report = { title: "NMR Prediction", sections: [] };
const payload = (extra: Record<string, unknown> = {}) =>
  ({ pluginId: "org.chemdraft.nmr.predictor", panelId: "panel.nmrPredictor.review", revision: 1, report, ...extra });

function receive(detail: unknown): PluginPanelReportPayload[] {
  const received: PluginPanelReportPayload[] = [];
  const stop = listenForPluginPanelReports((next) => received.push(next));
  window.dispatchEvent(new CustomEvent(PLUGIN_PANEL_REPORT_EVENT, { detail }));
  stop();
  return received;
}

describe("the panel bridge's nucleus messages", () => {
  it("sends a request that names the panel and the nucleus, and nothing else", async () => {
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const result = await requestPluginPanelNucleusSwitch("panel.nmrPredictor.review", "31P", 5);
    expect(result).toEqual({ ok: false, reason: "timeout" });
    expect(invoke).toHaveBeenCalledOnce();
    const [command, args] = invoke.mock.calls[0] as unknown as [string, { request: { id: string; request: Record<string, unknown> } }];
    // Through the authenticated action channel, where Rust adds the sender's window label itself.
    expect(command).toBe("plugin_panel_action_forward");
    expect(Object.keys(args)).toEqual(["request"]);
    expect(Object.keys(args.request).sort()).toEqual(["id", "request"]);
    expect(args.request.request).toEqual({
      panelId: "panel.nmrPredictor.review", sectionId: "nucleus-switch", control: "select", controlId: "nucleus", selected: "31P"
    });
  });

  it("reaches the document window's listener as an ordinary panel action", async () => {
    const handler = vi.fn();
    const stop = listenForPluginPanelActions(handler);
    const answer = requestPluginPanelNucleusSwitch("panel.nmrPredictor.review", "19F", 5);
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]![1]).toMatchObject({ panelId: "panel.nmrPredictor.review", selected: "19F" });
    stop();
    await answer;
  });

  it("sends the number of the report the choice was made on, and ignores one that is not a number", async () => {
    const handler = vi.fn();
    const stop = listenForPluginPanelActions(handler);
    const answer = requestPluginPanelNucleusSwitch("panel.nmrPredictor.review", "19F", 5, 7);
    expect(handler.mock.calls[0]![1]).toEqual({
      panelId: "panel.nmrPredictor.review", sectionId: "nucleus-switch", control: "select", controlId: "nucleus", selected: "19F", reportRevision: 7
    });
    window.dispatchEvent(new CustomEvent(PLUGIN_PANEL_ACTION_EVENT, {
      detail: { id: "a", request: { ...handler.mock.calls[0]![1], reportRevision: "7" } }
    }));
    expect(handler).toHaveBeenCalledOnce();
    stop();
    await answer;
  });

  it("ignores a malformed action envelope", () => {
    const handler = vi.fn();
    const stop = listenForPluginPanelActions(handler);
    for (const detail of [null, "x", {}, { id: "a" }, { id: "a", request: { panelId: "p" } }, { id: 4, request: {} }]) {
      window.dispatchEvent(new CustomEvent(PLUGIN_PANEL_ACTION_EVENT, { detail }));
    }
    stop();
    expect(handler).not.toHaveBeenCalled();
  });

  it("passes a valid menu with the report and drops a malformed one, keeping the report", () => {
    const menu = { options: ["1H", "19F"], selected: "19F", busy: true, error: "Why." };
    expect(receive(payload({ nucleusSwitch: menu, reportRevision: 1 }))).toEqual([payload({ nucleusSwitch: menu, reportRevision: 1 })]);
    // An older document window sends neither field.
    expect(receive(payload())).toEqual([payload()]);
    for (const bad of [{ ...menu, options: ["1H", "17O"] }, { ...menu, selected: "13C" }, { ...menu, busy: 1 }, [], 7]) {
      const [got] = receive(payload({ nucleusSwitch: bad }));
      expect(got).toEqual(payload());
      expect(got).not.toHaveProperty("nucleusSwitch");
    }
    expect(receive(payload({ reportRevision: "soon" }))[0]).not.toHaveProperty("reportRevision");
  });

  it("ignores a payload that is not a report message at all", () => {
    expect(receive({ pluginId: "x" })).toEqual([]);
    expect(receive(null)).toEqual([]);
  });
});
