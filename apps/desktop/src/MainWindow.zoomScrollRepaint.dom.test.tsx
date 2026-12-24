// @vitest-environment jsdom
// zoom-menu-stale-paint (macOS). At 100%, Zoom In (125%), then 200% from the zoom menu: a bond clicked onto the page
// appeared away from the pointer, and the rulers were off by the same amount, until one scroll notch. The canvas's
// scrollLeft/scrollTop, the rulers and hit testing agreed; only the painted scroll position was old. It is the WebKit
// fault of tabScrollRestore.ts: the scroll was set in the same turn in which the content grew. A zoom about the visible
// centre now runs the same pass: one pixel to a reachable neighbour in one frame, the written position in the next.
//
// jsdom has no compositor, so these tests cannot show the paint fault or its cure; they pin the writes and when the
// pass stops. The canvas, `.page-stage` and `.page` get the rulers-on geometry of App.css, as in
// MainWindow.tabScrollAfterPalette.dom.test.tsx, except that reading the scroll also clamps it to the range of the
// layout the DOM shows, as a browser does when the content shrinks. Animation frames run only when a test calls frame().
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRulerRenderState } from "@chemdraft/viewport-engine";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { DOM_COMMAND_EVENT } from "./window-manager";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
// The rulers' inputs, readable from the DOM.
vi.mock("@scena/react-ruler", () => ({
  default: (props: { type: string; scrollPos: number; zoom: number }) =>
    <canvas data-ruler={props.type} data-scroll-pos={String(props.scrollPos)} data-zoom={String(props.zoom)} />
}));
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The canvas's border box, and App.css's rulers-on `.page-stage` numbers (zoomCentreRulers.dom.test.tsx reads them from App.css). */
const CANVAS = { left: 0, top: 90, width: 1100, height: 720 };
const SCROLLBAR = 15;
const RULER = 32;
const PAD = { top: 76, right: 68, left: 100, floor: 32 };
const STAGE = { minWidth: 900, widthExtra: 136, minHeight: 1180, heightExtra: 120 };

type ScrollWrite = { axis: "left" | "top"; requested: number; result: number };
type Position = { left: number; top: number };

describe.each(["macos", "windows"] as const)("zoom scroll repaint (%s)", platform => {
  let root: Root, container: HTMLDivElement;
  let writes: ScrollWrite[];
  let frameQueue: Map<number, FrameRequestCallback>;

  beforeEach(() => {
    writes = []; frameQueue = new Map();
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    HTMLElement.prototype.setPointerCapture ??= () => {};
    HTMLElement.prototype.releasePointerCapture ??= () => {};
    HTMLElement.prototype.hasPointerCapture ??= () => false;
    window.history.replaceState(null, "", "/?agentBridge=1");
  });
  afterEach(async () => {
    await act(async () => root.unmount()); container.remove();
    window.history.replaceState(null, "", "/"); delete window.__CHEMDRAFT_AGENT__;
    vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const viewport = () => snapshot().viewport as Parameters<typeof createRulerRenderState>[0];
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
  /** Through the bridge, which waits for animation frames: only before holdFrames(). Waits out the zoom's repaint pass. */
  async function bridgeCommand(id: string) {
    await act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
    for (let index = 0; index < 3; index += 1) await settle();
  }
  /** As the zoom menu and the View menu deliver a command; does not wait for frames. */
  async function command(commandId: string) {
    await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
    await settle();
  }
  /** From here on animation frames run only when a test calls frame(), so writes between frames can be ordered. */
  function holdFrames() {
    // Far above jsdom's own handles: an effect cancelling a frame it requested before this must not hit one of these.
    let nextHandle = 1_000_000;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
      const handle = nextHandle++;
      frameQueue.set(handle, callback);
      return handle;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(handle => { frameQueue.delete(handle); });
    writes = [];
  }
  /** One animation frame: every callback requested before it, then the scroll events its writes queue. */
  async function frame() {
    const due = [...frameQueue.values()];
    frameQueue.clear();
    await act(async () => { for (const callback of due) callback(performance.now()); });
    await settle();
  }
  async function frames(count: number) { for (let index = 0; index < count; index += 1) await frame(); }

  /** App.css's rulers-on layout, from the stage's CSS variables as rendered now. */
  function installGeometry() {
    const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    const page = container.querySelector<HTMLElement>(".page")!;
    const stage = container.querySelector<HTMLElement>(".page-stage")!;
    expect(canvas.classList.contains("rulers-visible")).toBe(true);
    const css = (name: string) => parseFloat(stage.style.getPropertyValue(name)) || 0;
    const pageWidth = () => css("--page-layout-width") * css("--page-scale");
    const pageHeight = () => css("--page-layout-height") * css("--page-scale");
    const clientWidth = () => CANVAS.width - SCROLLBAR;
    const stageWidth = () => Math.max(clientWidth(), STAGE.minWidth, pageWidth() + STAGE.widthExtra);
    const pageX = () => PAD.left + Math.max(0, (stageWidth() - PAD.left - PAD.right - pageWidth()) / 2);
    const stageLeft = () => Math.max(0, PAD.floor - css("--page-translate-x") - (stageWidth() + PAD.left - PAD.right - pageWidth()) / 2);
    const stageTop = () => Math.max(0, PAD.floor - PAD.top - css("--page-translate-y"));
    const scrollWidth = () => Math.max(clientWidth(), stageLeft() + stageWidth(),
      stageLeft() + pageX() + css("--page-translate-x") + pageWidth());
    const clientHeight = () => CANVAS.height - (scrollWidth() > clientWidth() ? SCROLLBAR : 0);
    const stageHeight = () => Math.max(clientHeight(), STAGE.minHeight, pageHeight() + STAGE.heightExtra);
    const scrollHeight = () => Math.max(clientHeight(), stageTop() + stageHeight(),
      stageTop() + PAD.top + css("--page-translate-y") + pageHeight());
    const clamp = (value: number, max: number) => Number.isFinite(value) ? Math.round(Math.min(Math.max(value, 0), Math.max(0, max))) : 0;
    let left = 0, top = 0;
    const readLeft = () => (left = clamp(left, scrollWidth() - clientWidth()));
    const readTop = () => (top = clamp(top, scrollHeight() - clientHeight()));
    const write = (axis: ScrollWrite["axis"], requested: number, result: number, was: number) => {
      writes.push({ axis, requested, result });
      // The browser reports a scroll change asynchronously; MainWindow updates the rulers from it.
      if (result !== was) setTimeout(() => canvas.dispatchEvent(new Event("scroll")));
    };
    Object.defineProperties(canvas, {
      clientLeft: { value: 0 }, clientTop: { value: 0 }, clientWidth: { get: clientWidth }, clientHeight: { get: clientHeight },
      scrollWidth: { get: scrollWidth }, scrollHeight: { get: scrollHeight },
      scrollLeft: { get: readLeft, configurable: true, set: (value: number) => {
        const was = readLeft(); left = clamp(value, scrollWidth() - clientWidth()); write("left", value, left, was);
      } },
      scrollTop: { get: readTop, configurable: true, set: (value: number) => {
        const was = readTop(); top = clamp(value, scrollHeight() - clientHeight()); write("top", value, top, was);
      } }
    });
    Object.defineProperties(stage, {
      offsetWidth: { get: stageWidth }, offsetHeight: { get: stageHeight }, offsetLeft: { get: stageLeft }, offsetTop: { get: stageTop }
    });
    const rect = (l: number, t: number, w: number, h: number) =>
      ({ left: l, top: t, width: w, height: h, x: l, y: t, right: l + w, bottom: t + h, toJSON: () => ({}) }) as DOMRect;
    canvas.getBoundingClientRect = () => rect(CANVAS.left, CANVAS.top, CANVAS.width, CANVAS.height);
    page.getBoundingClientRect = () => rect(CANVAS.left + stageLeft() + pageX() + css("--page-translate-x") - readLeft(),
      CANVAS.top + stageTop() + PAD.top + css("--page-translate-y") - readTop(), pageWidth(), pageHeight());
    return { canvas, page };
  }

  /** What the rulers must show for the page as the canvas lays it out now (MainWindow updateRulerFrame). */
  function expectRulersAgreeWithCanvas(geometry: ReturnType<typeof installGeometry>) {
    const canvasRect = geometry.canvas.getBoundingClientRect(), pageRect = geometry.page.getBoundingClientRect();
    const page = snapshot().document.pages[0]!;
    const expected = {
      horizontal: createRulerRenderState(viewport(), page.width, (canvasRect.left + RULER - pageRect.left) / viewport().scale),
      vertical: createRulerRenderState(viewport(), page.height, (canvasRect.top + RULER - pageRect.top) / viewport().scale)
    };
    for (const type of ["horizontal", "vertical"] as const) {
      const ruler = container.querySelector<HTMLElement>(`[data-ruler="${type}"]`)!;
      expect(Number(ruler.dataset.scrollPos), `${type} ruler scroll`).toBeCloseTo(expected[type].scrollPos, 6);
      expect(Number(ruler.dataset.zoom), `${type} ruler zoom`).toBeCloseTo(expected[type].zoom, 6);
    }
  }

  async function mount() {
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(<MainWindow initialDocument={createPhase4Document("Tab A")} initialActiveToolCommandId="tool.select"
      initialPaletteMode="hidden" initialRulersVisible initialCrosshairsVisible={false} nativePalette={false}
      shortcutPlatform={platform} />));
    await settle();
    return installGeometry();
  }

  const scrollOf = (canvas: HTMLElement): Position => ({ left: canvas.scrollLeft, top: canvas.scrollTop });
  /** The writes, as positions: every writer here sets left and then top. */
  function written(): Array<{ requested: Position; result: Position }> {
    expect(writes.length % 2).toBe(0);
    const positions = [];
    for (let index = 0; index < writes.length; index += 2) {
      const [x, y] = [writes[index]!, writes[index + 1]!];
      expect([x.axis, y.axis]).toEqual(["left", "top"]);
      positions.push({ requested: { left: x.requested, top: y.requested }, result: { left: x.result, top: y.result } });
    }
    return positions;
  }
  /** The one-pixel move: reachable, at most 1px away on each axis, and not where the zoom left it. */
  function expectNudge(nudge: { requested: Position; result: Position }, from: Position) {
    expect(nudge.result, "reachable").toEqual(nudge.requested);
    expect(nudge.result).not.toEqual(from);
    expect(Math.abs(nudge.result.left - from.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(nudge.result.top - from.top)).toBeLessThanOrEqual(1);
  }
  /** Right after a centre zoom with frames held: runs its pass and checks that it ends at the zoom's own position. */
  async function expectRepaintPass(geometry: ReturnType<typeof installGeometry>) {
    expect(written(), "the zoom writes once, at once").toHaveLength(1);
    const zoom = written()[0]!;
    await frame();
    expect(written(), "nothing in the frame that paints the zoom").toHaveLength(1);
    await frame();
    expect(written()).toHaveLength(2);
    expectNudge(written()[1]!, zoom.result);
    await frame();
    expect(written()).toHaveLength(3);
    expect(written()[2], "the exact value first written").toEqual(zoom);
    await frames(2);
    expect(written(), "nothing more is written").toHaveLength(3);
    expect(scrollOf(geometry.canvas)).toEqual(zoom.result);
    expectRulersAgreeWithCanvas(geometry);
    return zoom;
  }

  async function wheelZoom(geometry: ReturnType<typeof installGeometry>, deltaY: number, client = { x: 700, y: 500 }) {
    await act(async () => {
      geometry.canvas.dispatchEvent(new WheelEvent("wheel", {
        bubbles: true, cancelable: true, ctrlKey: true, deltaY, clientX: client.x, clientY: client.y
      }));
    });
    await settle();
  }
  async function zoomKey(key: string, code: string) {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", {
        key, code, shiftKey: true, metaKey: platform === "macos", ctrlKey: platform !== "macos",
        bubbles: true, cancelable: true
      }));
    });
    await settle();
  }
  /** Zoom In and Zoom Out by their keys, Shift+Cmd+> and Shift+Cmd+< (Ctrl off macOS). */
  const zoomInKey = () => zoomKey(">", "Period");
  const zoomOutKey = () => zoomKey("<", "Comma");

  async function unmount() {
    await act(async () => root.unmount()); container.remove();
    delete window.__CHEMDRAFT_AGENT__;
    vi.mocked(window.requestAnimationFrame).mockRestore();
    vi.mocked(window.cancelAnimationFrame).mockRestore();
    writes = []; frameQueue.clear();
  }
  /** Presses a zoom key until the scale stops changing, then `repeats` times more, with `framesBetween` frames after each
   *  press, as a held key repeats. Returns where each press left the canvas, and where the last pass leaves it. */
  async function holdZoomKey(geometry: ReturnType<typeof installGeometry>, press: () => Promise<void>,
    framesBetween: number, repeats: number) {
    const steps: Array<Position & { scale: number }> = [];
    let atLimit = 0;
    while (atLimit <= repeats) {
      const scale = viewport().scale;
      await press();
      if (viewport().scale === scale) atLimit += 1;
      steps.push({ scale: viewport().scale, ...scrollOf(geometry.canvas) });
      await frames(framesBetween);
    }
    await frames(4);
    return { steps, end: scrollOf(geometry.canvas) };
  }

  it("Zoom In, then 200% from the zoom menu: the written position is written again after a one-pixel move", async () => {
    const geometry = await mount();
    holdFrames();
    await command("view.zoomIn");
    expect(viewport().scale).toBe(1.25);
    await expectRepaintPass(geometry);
    writes = [];
    await command("view.zoomPercent.200");
    expect(viewport().scale).toBe(2);
    const zoom = await expectRepaintPass(geometry);
    expect(zoom.result.left).toBeGreaterThan(0);
    expect(zoom.result.top).toBeGreaterThan(0);
  }, 30_000);

  it("the zoom key runs the pass too", async () => {
    const geometry = await mount();
    holdFrames();
    await zoomInKey();
    expect(viewport().scale).toBe(1.25);
    await expectRepaintPass(geometry);
  }, 30_000);

  it("a wheel zoom writes the scroll once per notch and starts no pass", async () => {
    const geometry = await mount();
    holdFrames();
    for (let notch = 1; notch <= 4; notch += 1) {
      const scale = viewport().scale;
      await wheelZoom(geometry, -100);
      expect(viewport().scale).toBeGreaterThan(scale);
      await frames(4);
      expect(written(), `after notch ${notch}`).toHaveLength(notch);
    }
    expectRulersAgreeWithCanvas(geometry);
  }, 30_000);

  /** Drops the write that ends a pass caught on its one-pixel neighbor, after checking that it is `saved`. */
  function takeWriteBack(saved: Position) {
    expect(written()[0]!.result, "the pending pass is ended on its saved position first").toEqual(saved);
    writes = writes.slice(2);
  }

  it.each([
    ["before the one-pixel move", 1],
    ["between the move and the write back", 2]
  ])("a wheel zoom %s ends the pass and keeps its own position", async (_when, framesBefore) => {
    const geometry = await mount();
    await bridgeCommand("view.zoomIn");
    holdFrames();
    await command("view.zoomPercent.200");
    const saved = scrollOf(geometry.canvas);
    await frames(framesBefore);
    writes = [];
    await wheelZoom(geometry, -100);
    if (framesBefore === 2) takeWriteBack(saved);
    expect(written()).toHaveLength(1);
    const wheel = written()[0]!;
    await frames(4);
    expect(written()).toHaveLength(1);
    expect(scrollOf(geometry.canvas)).toEqual(wheel.result);
    expectRulersAgreeWithCanvas(geometry);
  }, 30_000);

  it.each([
    ["before the one-pixel move", 1],
    ["between the move and the write back", 2]
  ])("another center zoom %s ends the pass and runs its own", async (_when, framesBefore) => {
    const geometry = await mount();
    await bridgeCommand("view.zoomIn");
    holdFrames();
    await command("view.zoomPercent.200");
    const saved = scrollOf(geometry.canvas);
    await frames(framesBefore);
    writes = [];
    await command("view.zoomPercent.400");
    expect(viewport().scale).toBe(4);
    if (framesBefore === 2) takeWriteBack(saved);
    await expectRepaintPass(geometry);
  }, 30_000);

  // Holding a zoom key repeats it about every two frames, while the canvas sits on the pass's one-pixel neighbor.
  it("Zoom In repeated every two frames, up to the maximum and on it, ends where finished passes end", async () => {
    const run = async (framesBetween: number) => {
      const geometry = await mount();
      holdFrames();
      return holdZoomKey(geometry, zoomInKey, framesBetween, 6);
    };
    const finished = await run(4);
    await unmount();
    const held = await run(2);
    expect(finished.steps.at(-1)!.scale).toBeGreaterThan(4);
    expect(held).toEqual(finished);
  }, 60_000);

  it("Zoom Out repeated every two frames, from the maximum, ends where finished passes end", async () => {
    const run = async (framesBetween: number) => {
      const geometry = await mount();
      for (let scale = 0; scale !== viewport().scale;) {
        scale = viewport().scale;
        await bridgeCommand("view.zoomIn");
      }
      holdFrames();
      return holdZoomKey(geometry, zoomOutKey, framesBetween, 2);
    };
    const finished = await run(4);
    await unmount();
    const held = await run(2);
    expect(finished.steps[0]!.scale).toBeGreaterThan(4);
    expect(held).toEqual(finished);
  }, 60_000);

  it("a wheel zoom that arrives on the one-pixel neighbor lands where it would without a pending pass", async () => {
    const run = async (framesBefore: number) => {
      const geometry = await mount();
      await bridgeCommand("view.zoomIn");
      holdFrames();
      await command("view.zoomPercent.200");
      await frames(framesBefore);
      await wheelZoom(geometry, -100);
      await frames(4);
      return { viewport: viewport(), scroll: scrollOf(geometry.canvas) };
    };
    const finished = await run(3);
    await unmount();
    expect(await run(2)).toEqual(finished);
  }, 60_000);

  /** A scroll that is not the pass's own, as a wheel turn makes it; returns where the canvas is then. */
  async function userScroll(canvas: HTMLElement, position: Position) {
    await act(async () => { canvas.scrollLeft = position.left; canvas.scrollTop = position.top; });
    const scrolled = scrollOf(canvas);
    await settle();
    writes = [];
    return scrolled;
  }
  /** Right after a user scroll with frames held: the wait, then one repaint pass at the user's position and no more. */
  async function expectRepaintAtUserScroll(geometry: ReturnType<typeof installGeometry>, scrolled: Position) {
    // The frame that sees the scroll and nine of the ten quiet ones.
    await frames(10);
    expect(written(), "nothing while the scroll has not stood still for 10 frames").toEqual([]);
    await frame();
    expect(written()).toHaveLength(1);
    expectNudge(written()[0]!, scrolled);
    await frame();
    expect(written()).toHaveLength(2);
    expect(written()[1]!.result, "written back").toEqual(scrolled);
    await frames(12);
    expect(written(), "nothing more is written").toHaveLength(2);
    expect(scrollOf(geometry.canvas)).toEqual(scrolled);
    expectRulersAgreeWithCanvas(geometry);
  }

  it.each([
    ["before the first frame", 0],
    ["before the one-pixel move", 1],
    ["between the move and the write back", 2]
  ])("a user scroll after a menu zoom, %s, wins and is repainted where it is", async (_when, framesBefore) => {
    const geometry = await mount();
    holdFrames();
    await command("view.zoomPercent.200");
    const zoomed = scrollOf(geometry.canvas);
    await frames(framesBefore);
    const scrolled = await userScroll(geometry.canvas, { left: zoomed.left, top: zoomed.top + 120 });
    await expectRepaintAtUserScroll(geometry, scrolled);
  }, 30_000);

  it("a user scroll back to 0,0 after a menu zoom is repainted at 0,0", async () => {
    const geometry = await mount();
    holdFrames();
    await command("view.zoomPercent.200");
    expect(scrollOf(geometry.canvas)).not.toEqual({ left: 0, top: 0 });
    const scrolled = await userScroll(geometry.canvas, { left: 0, top: 0 });
    expect(scrolled).toEqual({ left: 0, top: 0 });
    await expectRepaintAtUserScroll(geometry, scrolled);
  }, 30_000);

  /** After several frames the ruler updates have run, so a frame still queued is the pass's. */
  const expectPassRunning = () => expect(frameQueue.size, "the pass is still running").toBeGreaterThan(0);

  /** 200% from the menu, then a user scroll, with `framesAfter` frames of the pass behind it. */
  async function zoomThenScroll(framesAfter: number) {
    const geometry = await mount();
    await bridgeCommand("view.zoomIn");
    holdFrames();
    await command("view.zoomPercent.200");
    const zoomed = scrollOf(geometry.canvas);
    const scrolled = await userScroll(geometry.canvas, { left: zoomed.left - 40, top: zoomed.top + 120 });
    await frames(framesAfter);
    expectPassRunning();
    return { geometry, scrolled };
  }

  it.each([
    ["during the wait", 5],
    ["on the second run's one-pixel neighbor", 11]
  ])("a center zoom %s ends the pass and runs its own", async (_when, framesAfter) => {
    const { geometry, scrolled } = await zoomThenScroll(framesAfter);
    writes = [];
    await command("view.zoomPercent.400");
    expect(viewport().scale).toBe(4);
    if (framesAfter === 11) takeWriteBack(scrolled);
    await expectRepaintPass(geometry);
    await frames(12);
    expect(written(), "the ended pass writes nothing more").toHaveLength(3);
  }, 30_000);

  it("a wheel zoom during the wait ends the pass and starts none", async () => {
    const { geometry } = await zoomThenScroll(5);
    writes = [];
    await wheelZoom(geometry, -100);
    const wheel = written()[0]!;
    await frames(15);
    expect(written()).toHaveLength(1);
    expect(scrollOf(geometry.canvas)).toEqual(wheel.result);
    expectRulersAgreeWithCanvas(geometry);
  }, 30_000);

  it("zooming out to 0,0 from a scrolled view still runs the pass", async () => {
    const geometry = await mount();
    await bridgeCommand("view.zoomPercent.200");
    await settle();
    expect(scrollOf(geometry.canvas)).not.toEqual({ left: 0, top: 0 });
    holdFrames();
    await command("view.zoomPercent.25");
    const zoom = await expectRepaintPass(geometry);
    expect(zoom.result).toEqual({ left: 0, top: 0 });
  }, 30_000);

  it("a zoom that leaves an unscrolled view at 0,0 starts no pass", async () => {
    const geometry = await mount();
    expect(scrollOf(geometry.canvas)).toEqual({ left: 0, top: 0 });
    holdFrames();
    await command("view.zoomPercent.25");
    expect(written().map(write => write.result)).toEqual([{ left: 0, top: 0 }]);
    await frames(4);
    expect(written()).toHaveLength(1);
  }, 30_000);

  it("a centre zoom that also resets the page translate a wheel zoom left completes its pass", async () => {
    const geometry = await mount();
    holdFrames();
    await wheelZoom(geometry, -100, { x: 300, y: 200 });
    await frames(2);
    const before = viewport() as unknown as { translateX: number; translateY: number };
    expect([before.translateX, before.translateY], "the wheel zoom left a page translate").not.toEqual([0, 0]);
    writes = [];
    await command("view.zoomPercent.200");
    expect(viewport()).toMatchObject({ translateX: 0, translateY: 0 });
    await expectRepaintPass(geometry);
  }, 30_000);

  /** Tab B (zoomed to 200%) beside tab A (100%, unscrolled), with tab B active. */
  async function mountTwoTabs() {
    const geometry = await mount();
    await bridgeCommand("document.new");
    await bridgeCommand("view.zoomPercent.200");
    await settle();
    const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const clickTab = async (index: number) => {
      await act(async () => { tabs()[index]!.click(); });
      await settle();
    };
    return { geometry, clickTab };
  }

  it("a tab switch between the frames cancels the pass", async () => {
    const { geometry, clickTab } = await mountTwoTabs();
    holdFrames();
    await command("view.zoomPercent.400");
    await frames(2);
    writes = [];
    await clickTab(0);
    expect(viewport().scale).toBe(1);
    await frames(4);
    expect(written().map(write => write.requested), "only tab A's restore").toEqual([{ left: 0, top: 0 }]);
    expectRulersAgreeWithCanvas(geometry);
  }, 30_000);

  it("a tab switch during the wait ends the pass", async () => {
    const { geometry, clickTab } = await mountTwoTabs();
    holdFrames();
    await command("view.zoomPercent.400");
    const zoomed = scrollOf(geometry.canvas);
    await userScroll(geometry.canvas, { left: zoomed.left, top: zoomed.top + 120 });
    await frames(5);
    expectPassRunning();
    writes = [];
    await clickTab(0);
    expect(viewport().scale).toBe(1);
    await frames(15);
    expect(written().map(write => write.requested), "only tab A's restore").toEqual([{ left: 0, top: 0 }]);
    expectRulersAgreeWithCanvas(geometry);
  }, 30_000);

  it("a user scroll after a tab switch wins and is repainted where it is", async () => {
    const { geometry, clickTab } = await mountTwoTabs();
    await clickTab(0);
    holdFrames();
    await clickTab(1);
    const tabScroll = scrollOf(geometry.canvas);
    await frames(1);
    const scrolled = await userScroll(geometry.canvas, { left: tabScroll.left, top: tabScroll.top - 120 });
    await expectRepaintAtUserScroll(geometry, scrolled);
  }, 30_000);

  it("a center zoom ends a pending tab pass and runs its own", async () => {
    const { geometry, clickTab } = await mountTwoTabs();
    await clickTab(0);
    holdFrames();
    await clickTab(1);
    expect(viewport().scale).toBe(2);
    const tabScroll = scrollOf(geometry.canvas);
    await frames(2);
    expect(scrollOf(geometry.canvas), "on the one-pixel neighbor").not.toEqual(tabScroll);
    writes = [];
    await command("view.zoomPercent.400");
    takeWriteBack(tabScroll);
    await expectRepaintPass(geometry);
  }, 30_000);

  it("unmounting between the frames cancels the pass", async () => {
    await mount();
    holdFrames();
    await command("view.zoomPercent.200");
    await frame();
    await act(async () => root.unmount());
    writes = [];
    await frames(3);
    expect(writes).toEqual([]);
  }, 30_000);
});
