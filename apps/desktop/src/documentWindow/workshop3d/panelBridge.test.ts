// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { listenForWorkshop3dPanelActions, type Workshop3dPanelAction } from "./panelBridge";

const ACTION_EVENT = "chemdraft://workshop3d-panel-action";
const stops: (() => void)[] = [];
afterEach(() => stops.splice(0).forEach(stop => stop()));

/** The actions the document's listener lets through out of `payloads`, as the panel's own window would send them. */
function accepted(payloads: unknown[]): Workshop3dPanelAction[] {
  const got: Workshop3dPanelAction[] = [];
  stops.push(listenForWorkshop3dPanelActions(action => got.push(action)));
  for (const detail of payloads) window.dispatchEvent(new CustomEvent(ACTION_EVENT, { detail }));
  return got;
}

const base = { tabId: "t", moleculeId: "m" };
const setting = (key: unknown, value: unknown, more: object = {}) => ({ ...base, kind: "setting", key, value, ...more });

it("lets the charge halo setting through from the panel's own window, on and off", () => {
  expect(accepted([setting("chargeHalo", "on"), setting("chargeHalo", "off")]).map(action => (action as { value: string }).value))
    .toEqual(["on", "off"]);
});

it("refuses any other value of the charge halo, and a value of another setting under its key", () => {
  expect(accepted([
    setting("chargeHalo", "auto"), setting("chargeHalo", true), setting("chargeHalo", 1), setting("chargeHalo", undefined),
    setting("chargeHalo", "heteroatoms"), setting("chargeHalo", "on", { from: "auto" }),
    // Not a slider: a preview of it is no action.
    { ...base, kind: "preview", key: "chargeHalo", value: "on", from: "off" },
    setting("atomLabels", "on"), setting("halo", "on")
  ])).toEqual([]);
});

it("still passes the settings it passed before", () => {
  const got = accepted([
    setting("style", "stick"), setting("look", "flat"), setting("hydrogens", "none"), setting("atomLabels", "all"),
    setting("background", "card"), setting("depthFade", 0.5), setting("perspective", 0), setting("style", "ribbon"),
    setting("depthFade", 2)
  ]);
  expect(got).toHaveLength(7);
});
