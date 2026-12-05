// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DefaultNativeTextStyle } from "@chemdraft/chem-core";
import type { ArtInspectorEffectKind } from "./artInspectorModel";
import { objectCustomColorCommandId, objectEffectColorCommandId } from "./commands";
import {
  popoverWorkAreaAt, setCurrentWindowLogicalPosition, showCurrentToolsetPopoverWindow,
  type ToolsetArtStylePayload, type ToolsetPopoverContentPayload, type ToolsetTextStylePayload
} from "./window-manager";
import { PalettePopoverWindow } from "./PalettePopoverWindow";

const bridge = vi.hoisted(() => ({
  content: undefined as ((payload: ToolsetPopoverContentPayload) => void) | undefined,
  style: undefined as ((payload: ToolsetTextStylePayload) => void) | undefined,
  dismiss: undefined as (() => void) | undefined,
  preview: vi.fn(async (_command: string) => undefined),
  commit: vi.fn(async (_command: string) => undefined),
  cancel: vi.fn(async (_command: string) => undefined)
}));
vi.mock("./window-manager", async (importOriginal) => ({
  ...await importOriginal<typeof import("./window-manager")>(),
  listenForToolsetPopoverContent: async (handler: typeof bridge.content) => { bridge.content = handler; return () => {}; },
  listenForToolsetTextStyle: async (handler: typeof bridge.style) => { bridge.style = handler; return () => {}; },
  listenForToolsetPopoverDismiss: async (handler: typeof bridge.dismiss) => { bridge.dismiss = handler; return () => {}; },
  requestToolsetPopoverContent: vi.fn(async () => undefined), requestToolsetTextStyle: vi.fn(async () => undefined),
  setCurrentWindowLogicalSize: vi.fn(async () => undefined), setCurrentWindowLogicalPosition: vi.fn(async () => undefined),
  popoverWorkAreaAt: vi.fn(async () => undefined),
  showCurrentToolsetPopoverWindow: vi.fn(async () => true),
  sendPaletteCommandPreview: bridge.preview, sendPaletteCommandCommit: bridge.commit,
  sendPaletteCommandCancel: bridge.cancel
}));
// Keep this test about the native host's target/color/command routing. The real picker widgets
// (wheel, RGB, hex and palettes) are exercised in ToolPalette.dom.test.ts.
vi.mock("./ToolPalette", () => ({
  ColorPickerPopoverBody: (props: {
    activeColor?: string; value: string;
    onPreviewColor: (color: string) => void; onCommitColor: (color: string) => void;
  }) => createElement("div", null,
    createElement("output", { "data-color": props.activeColor }, props.value),
    createElement("button", { onClick: () => props.onPreviewColor("#123456") }, "Preview"),
    createElement("button", { onClick: () => props.onCommitColor("#abcdef") }, "Commit")
  ),
  symbolToolGlyph: () => undefined, toolbarCommandFlyoutGridStyle: () => ({})
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("native palette color targets", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(async () => {
    vi.clearAllMocks();
    container = document.createElement("div"); document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(createElement(PalettePopoverWindow, { toolsetId: "core.art", prewarm: true })));
    // A serialized color snapshot: unrelated inspector capabilities are not consumed by this host.
    const artStyle = {
      activePaintTarget: "fill",
      values: { fillColor: { value: "#112233" }, strokeColor: { value: "#445566" } },
      effectControls: {
        glow: { color: { value: "#aabbcc" } },
        shadow: { color: { value: "#ddeeff" } },
        sketch: { color: { value: "#778899" } }
      }
    } as ToolsetArtStylePayload;
    await act(async () => bridge.style!({ currentTextStyle: DefaultNativeTextStyle, currentTextScript: "normal", currentArtStyle: artStyle }));
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });
  async function open(effectKind?: ArtInspectorEffectKind) {
    await act(async () => bridge.content!({ toolsetId: "core.art", kind: "artColor", effectKind } as ToolsetPopoverContentPayload));
  }
  function click(text: string) {
    act(() => [...container.querySelectorAll("button")].find(button => button.textContent === text)!.click());
  }
  it.each([
    ["glow", "#aabbcc"], ["shadow", "#ddeeff"], ["sketch", "#778899"]
  ] as const)("previews and commits %s color without changing fill", async (kind, color) => {
    await open(kind);
    expect(container.querySelector("output")!.getAttribute("data-color")).toBe(color);
    click("Preview"); click("Commit");
    expect(bridge.preview).toHaveBeenCalledExactlyOnceWith(objectEffectColorCommandId(kind, "#123456"));
    expect(bridge.commit).toHaveBeenCalledExactlyOnceWith(objectEffectColorCommandId(kind, "#abcdef"));
  });
  it("clears drafts when reusing the same window for another effect or ordinary paint", async () => {
    await open("glow"); click("Preview");
    await open("shadow");
    expect(container.querySelector("output")!.textContent).toBe("#ddeeff");
    click("Preview");
    await open("shadow");
    expect(container.querySelector("output")!.textContent).toBe("#ddeeff");
    await open();
    expect(container.querySelector("output")!.textContent).toBe("#112233");
    click("Commit");
    expect(bridge.commit).toHaveBeenCalledExactlyOnceWith(objectCustomColorCommandId("#abcdef"));
  });
  it("refuses effect edits after dismissal and allows a fresh open", async () => {
    await open("glow");
    act(() => bridge.dismiss!());
    click("Preview"); click("Commit");
    expect(bridge.preview).not.toHaveBeenCalled(); expect(bridge.commit).not.toHaveBeenCalled();
    await open("shadow"); click("Commit");
    expect(bridge.commit).toHaveBeenCalledExactlyOnceWith(objectEffectColorCommandId("shadow", "#abcdef"));
  });
  // 1.2.4, Windows: an Effect swatch near the bottom of the screen opened its popover at the bare
  // below-anchor point (top 1208 + height 187 > availHeight 1296), with the CMYK row under the taskbar.
  it.each([1, 1.25, 1.5])("keeps the Effect color popover inside the work area near the taskbar at scale %s", async (scale) => {
    const workArea = { left: 0, top: 0, right: 2304, bottom: 1296, scale };
    vi.mocked(popoverWorkAreaAt).mockResolvedValue(workArea);
    const measured = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      { x: 0, y: 0, left: 0, top: 0, width: 252, height: 187, right: 252, bottom: 187, toJSON: () => ({}) } as DOMRect
    );
    try {
      const swatch = { left: 1500, top: 1182, right: 1522, bottom: 1204 };
      await act(async () => bridge.content!({
        toolsetId: "core.art", kind: "artColor", effectKind: "shadow", openedAt: 1, generation: 1,
        anchor: { x: swatch.left, y: swatch.bottom + 4, rect: swatch }
      } as ToolsetPopoverContentPayload));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const positions = vi.mocked(setCurrentWindowLogicalPosition).mock.calls.map(([position]) => position);
      expect(positions.length).toBeGreaterThan(0);
      for (const position of positions) {
        expect(position.y).toBeGreaterThanOrEqual(workArea.top);
        expect(position.y + 187).toBeLessThanOrEqual(workArea.bottom);
        // Flipped above its swatch rather than shifted over it.
        expect(position.y + 187).toBeLessThanOrEqual(swatch.top);
        expect(position.x + 252).toBeLessThanOrEqual(workArea.right);
      }
      // With its toolset id, so Rust reads the point at the owning palette's scale: where a
      // mixed-DPI pair's logical bounds overlap, the first match is the wrong monitor.
      expect(popoverWorkAreaAt).toHaveBeenCalledWith(1511, 1193, "core.art");
    } finally {
      measured.mockRestore();
    }
  });
  // A resize-driven placement awaiting the monitor query must not land after a newer open and move
  // the new popover back to the previous control.
  it("never lets a superseded resize placement move a newer popover", async () => {
    const resized: Array<() => void> = [];
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resized.push(callback); }
      observe() {}
      disconnect() {}
    });
    const measured = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      { x: 0, y: 0, left: 0, top: 0, width: 252, height: 187, right: 252, bottom: 187, toJSON: () => ({}) } as DOMRect
    );
    const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    let releaseFirstArea: () => void = () => {};
    const area = { left: 0, top: 0, right: 1920, bottom: 1040, scale: 1 };
    vi.mocked(popoverWorkAreaAt).mockImplementation((x) => x === 111
      ? new Promise<typeof area>(resolve => { releaseFirstArea = () => resolve(area); })
      : Promise.resolve(area));
    try {
      // A fresh window, so the size effect sees the ResizeObserver stub.
      act(() => root.unmount());
      root = createRoot(container);
      await act(async () => root.render(createElement(PalettePopoverWindow, { toolsetId: "core.art", prewarm: true })));
      const first = { left: 100, top: 100, right: 122, bottom: 122 };
      const second = { left: 500, top: 300, right: 522, bottom: 322 };
      await act(async () => bridge.content!({
        toolsetId: "core.art", kind: "artColor", openedAt: 1, generation: 1,
        anchor: { x: first.left, y: first.bottom + 4, rect: first }
      } as ToolsetPopoverContentPayload));
      await flush();
      // The first popover resizes; its placement waits on the (slow) monitor query.
      expect(resized.length).toBeGreaterThan(0);
      act(() => resized.forEach(callback => callback()));
      await flush();
      // A newer open on another control places itself while that query is still pending.
      await act(async () => bridge.content!({
        toolsetId: "core.art", kind: "artColor", openedAt: 2, generation: 2,
        anchor: { x: second.left, y: second.bottom + 4, rect: second }
      } as ToolsetPopoverContentPayload));
      await flush();
      expect(vi.mocked(setCurrentWindowLogicalPosition).mock.calls.at(-1)?.[0]).toEqual({ x: 500, y: 326 });
      // The stale query answers last: nothing may move the window back to the first control.
      releaseFirstArea();
      await flush();
      const positions = vi.mocked(setCurrentWindowLogicalPosition).mock.calls.map(([position]) => position);
      expect(positions).not.toContainEqual({ x: 100, y: 126 });
      expect(positions.at(-1)).toEqual({ x: 500, y: 326 });
    } finally {
      measured.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  // The reveal of an opening and a resize placement of the SAME opening race for the monitor query.
  // The resize started later, so it measured the newer size: the reveal must not write its older
  // position over it, and the popover shows only once the winning position write has settled.
  describe.each([false, true])("a reveal superseded by a same-opening resize (dismissed while pending: %s)", (dismiss) => {
    it(dismiss ? "never shows a popover dismissed while the newer placement is pending"
      : "writes no stale position and shows once after the newest placement", async () => {
      const resized: Array<() => void> = [];
      vi.stubGlobal("ResizeObserver", class {
        constructor(callback: () => void) { resized.push(callback); }
        observe() {}
        disconnect() {}
      });
      const box = (height: number) =>
        ({ x: 0, y: 0, left: 0, top: 0, width: 252, height, right: 252, bottom: height, toJSON: () => ({}) } as DOMRect);
      const measured = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(box(187));
      const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const area = { left: 0, top: 0, right: 1920, bottom: 1040, scale: 1 };
      let releaseArea: () => void = () => {};
      vi.mocked(popoverWorkAreaAt).mockImplementation(() =>
        new Promise<typeof area>(resolve => { releaseArea = () => resolve(area); }));
      let finishNewerWrite: () => void = () => {};
      let newerWriteStarted = false;
      vi.mocked(setCurrentWindowLogicalPosition).mockImplementation(async (position) => {
        if (position.x === 500 && position.y === 666) {
          newerWriteStarted = true;
          await new Promise<void>(resolve => { finishNewerWrite = resolve; });
        }
      });
      try {
        // A prewarmed window, remounted so the size effect sees the ResizeObserver stub.
        act(() => root.unmount());
        root = createRoot(container);
        await act(async () => root.render(createElement(PalettePopoverWindow, { toolsetId: "core.art", prewarm: true })));
        expect(resized.length).toBeGreaterThan(0);
        const swatch = { left: 500, top: 900, right: 522, bottom: 922 };
        await act(async () => bridge.content!({
          toolsetId: "core.art", kind: "artColor", effectKind: "shadow", openedAt: 1, generation: 1,
          anchor: { x: swatch.left, y: swatch.bottom + 4, rect: swatch }
        } as ToolsetPopoverContentPayload));
        // The reveal (252 x 187) is waiting on the monitor query.
        await vi.waitFor(() => expect(popoverWorkAreaAt).toHaveBeenCalled());
        // The content grows to 230 high before the query answers; the observer places it again.
        measured.mockReturnValue(box(230));
        act(() => resized.forEach(callback => callback()));
        await flush();
        releaseArea();
        await vi.waitFor(() => expect(newerWriteStarted).toBe(true));
        await flush();
        const positions = () => vi.mocked(setCurrentWindowLogicalPosition).mock.calls.map(([position]) => position);
        // Flipped above the swatch at the older height would be y = 900 - 4 - 187.
        expect(positions()).not.toContainEqual({ x: 500, y: 709 });
        expect(showCurrentToolsetPopoverWindow).not.toHaveBeenCalled();
        if (dismiss) act(() => bridge.dismiss!());
        finishNewerWrite();
        await flush();
        await flush();
        expect(positions()).not.toContainEqual({ x: 500, y: 709 });
        expect(positions().at(-1)).toEqual({ x: 500, y: 666 });
        if (dismiss) expect(showCurrentToolsetPopoverWindow).not.toHaveBeenCalled();
        else expect(showCurrentToolsetPopoverWindow).toHaveBeenCalledTimes(1);
      } finally {
        measured.mockRestore();
        vi.mocked(setCurrentWindowLogicalPosition).mockImplementation(async () => undefined);
        vi.mocked(popoverWorkAreaAt).mockImplementation(async () => undefined);
        vi.unstubAllGlobals();
      }
    });
  });
  // The hand port of the work-area query (the release keeps its own work-area helper unchanged),
  // against the real window-manager module and a mocked native side.
  it("asks the native side for the owning toolset's work area and scale, with fallbacks", async () => {
    const actual = await vi.importActual<typeof import("./window-manager")>("./window-manager");
    const answers = { boundsAt: vi.fn(), ownWorkArea: vi.fn() };
    const invoked = vi.fn(async (command: string, payload: unknown) => {
      if (command === "monitor_logical_bounds_at") return answers.boundsAt(payload);
      if (command === "current_window_logical_work_area") return answers.ownWorkArea();
    });
    expect(await actual.popoverWorkAreaAt(1511, 1193, "core.art")).toBeUndefined();
    mockWindows("toolset-core-art-popover");
    mockIPC(invoked);
    try {
      const bounds = { left: 0, top: 0, right: 2304, bottom: 1440 };
      const workArea = { left: 0, top: 0, right: 2304, bottom: 1296 };
      answers.ownWorkArea.mockResolvedValue({ left: -1920, top: 24, right: 0, bottom: 1040 });
      // The nested work area, with the monitor's scale.
      answers.boundsAt.mockResolvedValue({ ...bounds, workArea, scale: 1.25 });
      expect(await actual.popoverWorkAreaAt(1511, 1193, "core.art")).toEqual({ ...workArea, scale: 1.25 });
      expect(invoked).toHaveBeenCalledWith("monitor_logical_bounds_at", { x: 1511, y: 1193, toolsetId: "core.art" });
      expect(answers.boundsAt).toHaveBeenLastCalledWith({ x: 1511, y: 1193, toolsetId: "core.art" });
      expect(answers.ownWorkArea).not.toHaveBeenCalled();
      // No usable nested work area: the whole monitor; no usable scale: none.
      answers.boundsAt.mockResolvedValue({ ...bounds, workArea: { left: 0 }, scale: 0 });
      expect(await actual.popoverWorkAreaAt(10, 20, "core.main")).toEqual(bounds);
      answers.boundsAt.mockResolvedValue({ ...bounds, scale: Number.NaN });
      expect(await actual.popoverWorkAreaAt(10, 20, "core.main")).toEqual(bounds);
      answers.boundsAt.mockResolvedValue({ ...bounds, scale: 2 });
      expect(await actual.popoverWorkAreaAt(10, 20, "core.main")).toEqual({ ...bounds, scale: 2 });
      expect(answers.ownWorkArea).not.toHaveBeenCalled();
      // No monitor under the point, or the query fails: this window's own work area at its scale.
      vi.stubGlobal("devicePixelRatio", 1.5);
      answers.boundsAt.mockResolvedValue(null);
      expect(await actual.popoverWorkAreaAt(9000, 0, "core.art")).toEqual({ left: -1920, top: 24, right: 0, bottom: 1040, scale: 1.5 });
      answers.boundsAt.mockRejectedValue(new Error("no monitor"));
      expect(await actual.popoverWorkAreaAt(9000, 0, "core.art")).toEqual({ left: -1920, top: 24, right: 0, bottom: 1040, scale: 1.5 });
      expect(answers.ownWorkArea).toHaveBeenCalledTimes(2);
      // Both fail: undefined.
      answers.ownWorkArea.mockRejectedValue(new Error("no monitor"));
      expect(await actual.popoverWorkAreaAt(9000, 0, "core.art")).toBeUndefined();
    } finally {
      clearMocks();
      vi.unstubAllGlobals();
    }
  });
});
