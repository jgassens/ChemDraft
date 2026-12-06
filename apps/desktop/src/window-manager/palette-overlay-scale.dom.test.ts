// @vitest-environment jsdom
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { listen } from "@tauri-apps/api/event";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PaletteWindow } from "../PaletteWindow";
import { createPhase4Document, getSelectedMolecule, insertNativeMolfileMolecule } from "../documentWorkflow";
import { PALETTE_TOOLTIP_DOM_EVENT, type PaletteTooltipDomDetail } from "../toolbars/toolbarTooltip";
import { useBondStereoPopover } from "../useBondStereoPopover";
import {
  cssToNativeLogicalFactor, currentWindowLogicalPosition, PALETTE_TOOLTIP_SHOW_EVENT, requestToolsetPopoverContent,
  type PaletteTooltipPayload, type ToolsetPopoverContentPayload
} from "./index";

const origin = { x: 200, y: 300 };
const rect = { x: 100, y: 28, left: 100, right: 140, top: 28, bottom: 40, width: 40, height: 12, toJSON() {} };
const anchor = { x: 325, y: 355 };
const invoke = vi.fn((_command: string, _args?: unknown): unknown => undefined);
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("devicePixelRatio", 1.5625);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mockWindows("toolset-core-main");
  invoke.mockReset().mockImplementation(command => {
    if (command === "window_logical_position") return { ...origin, scale: 1.25 };
  });
  mockIPC(invoke, { shouldMockEvents: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  clearMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["windows", 1.25, 1.25, 100, 300, 340],
  ["windows", 1.5625, 1.25, 100, 325, 350],
  ["windows", 1.875, 1.25, 100, 350, 360],
  ["windows", 1.5625, 1.25, -8, 190, 350],
  ["macos", 2, 2, 100, 300, 340],
  ["linux", 2, 2, 100, 300, 340]
] as const)("uses %s page ratio %s and native scale %s for local x=%s", async (platform, ratio, scale, localX, x, y) => {
  invoke.mockReturnValue({ ...origin, scale });
  const position = await currentWindowLogicalPosition("outer", { includeScale: true });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("window_logical_position", {});
  const factor = cssToNativeLogicalFactor(platform, ratio, position?.scale);
  expect.soft(position).toEqual({ ...origin, scale });
  expect({ x: position!.x + localX * factor, y: position!.y + 40 * factor }).toEqual({ x, y });
  expect({ x: position!.x + 0 * factor, y: position!.y + 0 * factor }).toEqual(origin);
});

it("keeps the position-only shape by default and accepts a legacy reply without scale", async () => {
  expect(await currentWindowLogicalPosition()).toEqual(origin);
  invoke.mockReturnValueOnce(origin);
  expect(await currentWindowLogicalPosition("inner", { includeScale: true })).toEqual(origin);
  expect(invoke.mock.calls).toEqual([["window_logical_position", {}], ["window_logical_position", { contentOrigin: true }]]);
});

it("uses a unit factor if the page ratio or native scale is unavailable or invalid", () => {
  for (const [ratio, scale] of [[1.25, undefined], [1, -1], [0, 1], [Infinity, 1], [1, NaN]] as const) {
    expect(cssToNativeLogicalFactor("windows", ratio, scale)).toBe(1);
  }
});

async function expectScaledFlyout(toolsetId: string, open: () => void) {
  const content = vi.fn();
  const stop = await listen<ToolsetPopoverContentPayload>("chemdraft://toolset-popover-content", ({ payload }) => {
    content(payload.toolsetId, payload.anchor);
  });
  try {
    await act(async () => open());
    const opens = invoke.mock.calls.filter(([command]) => command === "open_toolset_popover");
    expect.soft(opens).toEqual([["open_toolset_popover", expect.objectContaining({ toolsetId, ...anchor })]]);
    expect.soft(content).toHaveBeenCalledExactlyOnceWith(toolsetId, anchor);
    await act(async () => { await requestToolsetPopoverContent(toolsetId); });
    expect.soft(content).toHaveBeenCalledTimes(2);
    expect(content).toHaveBeenLastCalledWith(toolsetId, anchor);
  } finally {
    stop();
  }
}

it("opens a toolbar flyout below its scaled button and replays the same anchor", async () => {
  await act(async () => root.render(createElement(PaletteWindow, { toolsetId: "core.main", platform: "windows" })));
  const button = container.querySelector<HTMLButtonElement>('button[data-command-id="tool.benzene"]')!;
  button.closest<HTMLElement>("[data-command-flyout]")!.getBoundingClientRect = () => rect;
  await expectScaledFlyout("core.main", () => {
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
});

it("converts the toolbar hover center and both tooltip gaps", async () => {
  await act(async () => root.render(createElement(PaletteWindow, { toolsetId: "core.main", platform: "windows" })));
  const show = vi.fn<(payload: PaletteTooltipPayload) => void>();
  const stop = await listen<PaletteTooltipPayload>(PALETTE_TOOLTIP_SHOW_EVENT, event => show(event.payload));
  try {
    await act(async () => window.dispatchEvent(new CustomEvent<PaletteTooltipDomDetail>(PALETTE_TOOLTIP_DOM_EVENT, {
      detail: { visible: true, title: "Benzene", anchor: rect }
    })));
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      anchorCenterX: 350, belowY: 357.5, aboveY: 327.5, sourceToolsetId: "core.main"
    }));
  } finally {
    stop();
  }
});

it("opens the document E/Z flyout with scaled offsets from the inner origin", async () => {
  await ensureOclResources();
  const { molfile } = depictSmiles2D("CC=CC", { openUnspecifiedDoubleBonds: true });
  const document = insertNativeMolfileMolecule(createPhase4Document(), { x: 250, y: 250 }, molfile, "molfile-v2000");
  const molecule = getSelectedMolecule(document)!;
  const bond = molecule.bonds.find(candidate => candidate.stereo === "either")!;
  function Badge() {
    const open = useBondStereoPopover({
      document, targets: [{ objectId: molecule.id, bondId: bond.id }], reader: undefined,
      select() {}, invoke() {}, focusCanvas() {}
    }, "windows");
    return createElement("button", { onClick: () => open({ objectId: molecule.id, bondId: bond.id, rect, keyboard: false }) });
  }
  await act(async () => root.render(createElement(Badge)));
  await expectScaledFlyout("core.bondStereo", () => container.querySelector("button")!.click());
  expect(invoke).toHaveBeenCalledWith("window_logical_position", { contentOrigin: true });
});
