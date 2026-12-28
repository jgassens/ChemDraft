// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantCapabilityPermissions, type PluginAssistantToolResult } from "@chemdraft/plugin-api";
import { createEmptyDocument } from "@chemdraft/chem-core";
import { getAssistantHistoryPort } from "./assistant/historyPort";
import { objectRect, overlaps } from "./assistant/placement";
import type { DesktopPluginRuntime } from "./plugins/createPluginRuntime";
import { MainWindow } from "./MainWindow";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";
import * as canvasOcclusion from "./window-manager/canvasOcclusion";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
const captured = vi.hoisted(() => ({ runtime: undefined as DesktopPluginRuntime | undefined }));
// The runtime is the real one with its default assistant context, so the port's reading reaches the tools
// the way it does in the app.
vi.mock("./plugins/createPluginRuntime", async original => {
  const actual = await original<typeof import("./plugins/createPluginRuntime")>();
  return { ...actual, createPluginRuntime: (options: import("./plugins/createPluginRuntime").DesktopPluginRuntimeOptions) => {
    captured.runtime = actual.createPluginRuntime(options);
    return captured.runtime;
  } };
});
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

// The document window sits at (100, 200) on the desktop with its page 30 units below the frame's top.
const FRAME = { x: 100, y: 200, width: 792, height: 642 };
const OFFSET: [number, number] = [0, 30];
const reading = (rects: { x: number; y: number; width: number; height: number }[], positionsKnown = true): canvasOcclusion.CanvasOcclusion => ({
  documentFrame: FRAME, webviewOffset: OFFSET, screenUnitsPerCssPixel: 1, positionsKnown,
  coveringRects: rects.map(rect => ({ ...rect, x: rect.x + FRAME.x + OFFSET[0], y: rect.y + FRAME.y + OFFSET[1] }))
});

describe("an assistant insert keeps clear of the floating windows over the page", () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    captured.runtime = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The canvas shows 792 × 612 CSS px; `page` is the page element's box in the same client coordinates. */
  async function mount(page = { left: 0, top: 0, width: 792, height: 612 }) {
    await act(async () => root.render(<MainWindow initialDocument={createEmptyDocument()} initialActiveToolCommandId="tool.select"
      initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} />));
    const box = (left: number, top: number, width: number, height: number) => ({ x: left, y: top, left, top,
      right: left + width, bottom: top + height, width, height, toJSON: () => ({}) }) as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page")) {
      element.getBoundingClientRect = () => box(page.left, page.top, page.width, page.height);
    }
    for (const element of container.querySelectorAll<HTMLElement>(".canvas-region")) {
      element.getBoundingClientRect = () => box(0, 0, 792, 612);
      Object.defineProperties(element, { clientWidth: { configurable: true, value: 792 }, clientHeight: { configurable: true, value: 612 } });
    }
    return getAssistantHistoryPort();
  }
  async function command(commandId: string) {
    await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
  }
  async function insertText(text: string) {
    let result!: PluginAssistantToolResult;
    await act(async () => {
      const id = "org.chemdraft.coveredTest";
      const commandId = "plugin.coveredTest.run";
      captured.runtime!.registerPlugin({ id, name: "Covered test", version: "0.1.0", apiVersion: "^0.1.14",
        entry: "test.js", permissions: [...AssistantCapabilityPermissions], contributes: { commands: [{ id: commandId, title: "Test" }] }
      }, { commandHandlers: { [commandId]: async context => {
        const request = await context.assistant!.beginRequest({ prompt: text });
        try { result = await context.assistant!.callTool({ name: "insert_text", input: { text } }); }
        finally { await context.assistant!.endRequest(request); }
      } } });
      await captured.runtime!.host.invokeCommand(commandId);
      captured.runtime!.unregisterPlugin(id);
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const ids = result.structuredContent!.objectIds as string[];
    const object = getAssistantHistoryPort().read("initial")!.pages[0]!.objects.find(candidate => candidate.id === ids[0])!;
    return objectRect(object);
  }

  it("reads the windows once and lands beside the one over the middle of the view", async () => {
    const port = await mount();
    const chat = { x: 296, y: 206, width: 200, height: 200 };
    const read = vi.spyOn(canvasOcclusion, "readCanvasOcclusion").mockResolvedValue(reading([chat]));
    const bounds = await insertText("Beside the chat");
    expect(read).toHaveBeenCalledTimes(1);
    expect(overlaps(bounds, chat)).toBe(false);
    const view = port.getViewportRect!("initial")!;
    expect(bounds.x).toBeGreaterThanOrEqual(view.x);
    expect(bounds.y).toBeGreaterThanOrEqual(view.y);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(view.x + view.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(view.y + view.height);
    // One undo entry takes the insert away again.
    await command("edit.undo");
    expect(port.read("initial")!.pages[0]!.objects).toHaveLength(0);
  }, 30_000);

  it("lands where it would without windows when the positions are not known", async () => {
    const port = await mount();
    vi.spyOn(canvasOcclusion, "readCanvasOcclusion").mockResolvedValue(undefined);
    const today = await insertText("Today");
    await command("edit.undo");
    vi.spyOn(canvasOcclusion, "readCanvasOcclusion").mockResolvedValue(reading([{ x: 0, y: 0, width: 792, height: 612 }], false));
    expect(await port.getCoveredRects!("initial")).toBeUndefined();
    expect(await insertText("Today")).toEqual(today);
  }, 30_000);

  it("turns the reading into page coordinates of a zoomed and scrolled page", async () => {
    // The page is scrolled 150 px left and 80 px up and drawn at the zoom the menu command sets.
    const port = await mount({ left: -150, top: -80, width: 2400, height: 3000 });
    await command("view.zoomIn");
    await command("view.zoomIn");
    const view = port.getViewportRect!("initial")!;
    const scale = 792 / view.width;
    expect(scale).toBeGreaterThan(1);
    const chat = { x: 300, y: 200, width: 240, height: 260 };
    vi.spyOn(canvasOcclusion, "readCanvasOcclusion").mockResolvedValue(reading([chat]));
    const [covered] = (await port.getCoveredRects!("initial"))!;
    expect(covered!.x).toBeCloseTo((chat.x + 150) / scale, 6);
    expect(covered!.y).toBeCloseTo((chat.y + 80) / scale, 6);
    expect(covered!.width).toBeCloseTo(chat.width / scale, 6);
    expect(covered!.height).toBeCloseTo(chat.height / scale, 6);
    const bounds = await insertText("Zoomed");
    expect(overlaps(bounds, covered!)).toBe(false);
    expect(bounds.x).toBeGreaterThanOrEqual(view.x - 1e-6);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(view.x + view.width + 1e-6);
  }, 30_000);

  it("reads nothing for a tab that is not the active one", async () => {
    const port = await mount();
    await command("document.new");
    const read = vi.spyOn(canvasOcclusion, "readCanvasOcclusion").mockResolvedValue(reading([{ x: 0, y: 0, width: 50, height: 50 }]));
    expect(await port.getCoveredRects!("initial")).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  }, 30_000);
});
