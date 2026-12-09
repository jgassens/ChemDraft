// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewportState } from "@chemdraft/viewport-engine";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { buildDocumentSessionEnvelope, createDocumentSessionSource, DOCUMENT_SESSION_SAVE_DEBOUNCE_MS } from "./documentSession";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";

/**
 * The page translate holds a pointer zoom's anchor (Cmd/Ctrl+wheel, pinch) and nothing else: a
 * zoom about the visible centre sets it back to 0 and the page returns to its resting place, a
 * window resize does the same on each axis where the page fits, and the session file never stores
 * or restores an off-centre page.
 */
const native = vi.hoisted(() => ({ session: undefined as unknown, saveSession: vi.fn<(value: unknown) => Promise<void>>() }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
vi.mock("./window-manager", async original => ({
  ...await original<typeof import("./window-manager")>(),
  isDesktopRuntime: () => true,
  loadDocumentSession: async () => native.session,
  saveDocumentSession: native.saveSession,
  loadToolsetLayoutState: async () => undefined,
  listToolsetWindowStates: async () => [],
  setToolbarsMenu: async () => {}
}));

const CANVAS = { left: 140, top: 90, width: 1600, height: 1000 };

describe("page translate after zooms, resizes and session restore", () => {
  let container: HTMLDivElement, root: Root;
  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const viewport = () => snapshot().viewport as { scale: number; translateX: number; translateY: number };
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    vi.spyOn(window, "focus").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    native.session = undefined; native.saveSession.mockReset(); native.saveSession.mockResolvedValue();
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount()); container.remove();
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/"); delete window.__CHEMDRAFT_AGENT__;
  });

  async function mount(title: string) {
    await act(async () => root.render(<MainWindow initialDocument={createPhase4Document("Start")} initialActiveToolCommandId="tool.select"
      initialPaletteMode="hidden" initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette />));
    for (let attempt = 0; attempt < 100 && snapshot().document.title !== title; attempt += 1) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    }
    expect(snapshot().document.title).toBe(title);
  }

  /** The `.page-stage` geometry jsdom lacks: centred page, 68px side and 44px top padding. */
  function geometry() {
    const canvas = container.querySelector<HTMLElement>('[aria-label="Document workspace"]')!;
    const page = container.querySelector<HTMLElement>(".page")!;
    const stage = container.querySelector<HTMLElement>(".page-stage")!;
    const scale = () => Number(stage.style.getPropertyValue("--page-scale"));
    const stageWidth = () => Math.max(CANVAS.width, 900, 816 * scale() + 136);
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON: () => ({}) });
    Object.defineProperties(canvas, {
      clientLeft: { value: 0 }, clientTop: { value: 0 }, clientWidth: { value: CANVAS.width }, clientHeight: { value: CANVAS.height }
    });
    Object.defineProperties(stage, {
      offsetWidth: { get: stageWidth }, offsetHeight: { get: () => Math.max(CANVAS.height, 1180, 1056 * scale() + 120) },
      offsetLeft: { value: 0 }, offsetTop: { value: 0 }
    });
    canvas.getBoundingClientRect = () => rect(CANVAS.left, CANVAS.top, CANVAS.width, CANVAS.height);
    page.getBoundingClientRect = () => {
      const width = 816 * scale(), height = 1056 * scale();
      const tx = parseFloat(stage.style.getPropertyValue("--page-translate-x")) || 0;
      const ty = parseFloat(stage.style.getPropertyValue("--page-translate-y")) || 0;
      return rect(CANVAS.left + 68 + (stageWidth() - 136 - width) / 2 - canvas.scrollLeft + tx,
        CANVAS.top + 44 - canvas.scrollTop + ty, width, height);
    };
    canvas.scrollLeft = 0; canvas.scrollTop = 0;
    return { canvas, page };
  }

  async function wheelOut(canvas: HTMLElement, at: { x: number; y: number }) {
    await act(async () => {
      canvas.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: 100, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
    });
  }
  const command = (commandId: string) =>
    act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });

  function sessionWith(view: object) {
    const document = createPhase4Document("Zoomed");
    return { ...buildDocumentSessionEnvelope(createDocumentSessionSource(document), { dirty: false }, "Zoomed", false), view };
  }

  it("a centre zoom takes a pointer zoom's translate back to 0 and re-centres the page", async () => {
    await mount("Start");
    const { canvas, page } = geometry();
    const pointer = { x: 600, y: 300 };
    const before = page.getBoundingClientRect();
    const point = { x: (pointer.x - before.left) / viewport().scale, y: (pointer.y - before.top) / viewport().scale };
    await wheelOut(canvas, pointer);
    // The page fits the window after the wheel: the translate holds the point under the pointer.
    expect(viewport().translateX).not.toBe(0);
    expect(viewport().translateY).not.toBe(0);
    const held = page.getBoundingClientRect();
    expect(held.left + point.x * viewport().scale).toBeCloseTo(pointer.x, 6);
    expect(held.top + point.y * viewport().scale).toBeCloseTo(pointer.y, 6);
    for (const commandId of ["view.zoomIn", "view.zoomPercent.50", "view.zoomPercent.50"]) {
      await command(commandId);
      expect(viewport(), commandId).toMatchObject({ translateX: 0, translateY: 0 });
      const rect = page.getBoundingClientRect();
      expect(rect.left + rect.width / 2, commandId).toBeCloseTo(CANVAS.left + CANVAS.width / 2, 6);
      await wheelOut(canvas, pointer);
      expect(viewport().translateX).not.toBe(0);
    }
  }, 30_000);

  it("a window resize sets the translate back to 0 where the page fits", async () => {
    await mount("Start");
    const { canvas, page } = geometry();
    await wheelOut(canvas, { x: 600, y: 300 });
    expect(viewport().translateX).not.toBe(0);
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(viewport()).toMatchObject({ translateX: 0, translateY: 0 });
    const rect = page.getBoundingClientRect();
    expect(rect.left + rect.width / 2).toBeCloseTo(CANVAS.left + CANVAS.width / 2, 6);
  }, 30_000);

  it("restores a session at translate 0 and saves translate 0 while a pointer zoom holds one", async () => {
    native.session = sessionWith({
      viewport: { ...createViewportState({ scale: 0.5 }), translateX: -180, translateY: 64 }, scrollLeft: 0, scrollTop: 0
    });
    await mount("Zoomed");
    expect(viewport()).toMatchObject({ scale: 0.5, translateX: 0, translateY: 0 });
    const { canvas } = geometry();
    await wheelOut(canvas, { x: 600, y: 300 });
    // The tab keeps its translate on screen; the session file does not.
    expect(viewport().translateX).not.toBe(0);
    native.saveSession.mockClear();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, DOCUMENT_SESSION_SAVE_DEBOUNCE_MS + 200)); });
    expect(native.saveSession).toHaveBeenCalled();
    const saved = JSON.parse(JSON.stringify(native.saveSession.mock.calls.at(-1)![0])) as { tabs: { view: { viewport: object } }[] };
    expect(saved.tabs[0]!.view.viewport).toMatchObject({ translateX: 0, translateY: 0 });
    expect(viewport().translateX).not.toBe(0);
  }, 30_000);
});
