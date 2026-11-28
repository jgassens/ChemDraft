// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhase4Document } from "./documentWorkflow";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";
import { PLUGIN_DIAGNOSTICS_COMMAND_ID } from "./plugins/pluginMenuModel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

// A 1440x900 browser window: the canvas fills the width below a 40px strip (overlay scrollbars); the
// plugin surface docks at top 96px, right 8px, 430px wide, as App.css's .plugin-surface does.
const WINDOW = { width: 1440, canvasTop: 40, canvasHeight: 860 };
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON: () => ({}) }) as DOMRect;

/** Lays out the canvas, page and plugin surface as the page-stage CSS would (App.css .page-stage). */
function installLayout() {
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".canvas-region")) return rect(0, WINDOW.canvasTop, WINDOW.width, WINDOW.canvasHeight);
    if (this.matches("[data-canvas-occluder]")) return rect(WINDOW.width - 8 - 430, 96, 430, 620);
    if (this.matches(".page")) {
      const stage = this.closest<HTMLElement>(".page-stage")!;
      const canvas = this.closest<HTMLElement>(".canvas-region")!;
      const px = (name: string) => parseFloat(stage.style.getPropertyValue(name)) || 0;
      const scale = Number(stage.style.getPropertyValue("--page-scale"));
      const insetLeft = px("--page-stage-inset-left"), insetRight = px("--page-stage-inset-right");
      const width = 816 * scale, height = 1056 * scale;
      const stageWidth = Math.max(WINDOW.width, 900, width + 136 + insetLeft + insetRight);
      const contentWidth = stageWidth - 136 - insetLeft - insetRight;
      return rect(68 + insetLeft + (contentWidth - width) / 2 - canvas.scrollLeft + px("--page-translate-x"),
        WINDOW.canvasTop + 44 - canvas.scrollTop, width, height);
    }
    return original.call(this);
  });
  for (const [name, value] of [["clientWidth", WINDOW.width], ["clientHeight", WINDOW.canvasHeight]] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
      ?? Object.getOwnPropertyDescriptor(Element.prototype, name)!;
    vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function (this: HTMLElement) {
      return this.matches(".canvas-region") ? value : descriptor.get!.call(this);
    });
  }
}

// Each test imports a fresh MainWindow (see mount), and the first import is slow.
describe("initial page view", { timeout: 30_000 }, () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    installLayout();
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount()); container.remove();
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    Reflect.deleteProperty(import.meta.env, "CHEMDRAFT_TOOLBAR_PROFILE");
    vi.resetModules();
  });

  /** A fresh MainWindow, so its module-level profile reads the stubbed env as a build would. */
  async function mount(profile: string | undefined) {
    if (profile) {
      vi.stubEnv("CHEMDRAFT_TOOLBAR_PROFILE", profile);
      Object.assign(import.meta.env, { CHEMDRAFT_TOOLBAR_PROFILE: profile });
    }
    vi.resetModules();
    const { MainWindow } = await import("./MainWindow");
    await act(async () => root.render(createElement(MainWindow, { initialDocument: createPhase4Document("Initial view"),
      initialPaletteMode: "floating", nativePalette: false, initialRulersVisible: false, initialCrosshairsVisible: false })));
    return {
      canvas: container.querySelector<HTMLElement>(".canvas-region")!,
      stage: container.querySelector<HTMLElement>(".page-stage")!,
      page: container.querySelector<HTMLElement>(".page")!,
      zoom: () => container.querySelector<HTMLSelectElement>('[aria-label="Document zoom percentage"]')?.selectedOptions[0]?.textContent
    };
  }
  const command = (commandId: string) =>
    act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));

  it("opens the game build at 120% and centres the page left of the panel when it docks", async () => {
    const { canvas, stage, page, zoom } = await mount("molecule-drawing");
    expect(Number(stage.style.getPropertyValue("--page-scale"))).toBe(1.2);
    expect(zoom()).toBe("120%");
    // First layout, no panel yet: centred in the whole canvas, top of the page in view.
    expect(page.getBoundingClientRect().left).toBeCloseTo((1440 - 979.2) / 2, 6);
    expect(canvas.scrollTop).toBe(0);

    await command(PLUGIN_DIAGNOSTICS_COMMAND_ID); // the browser build's plugin surface docks over the canvas
    expect(container.querySelector("[data-canvas-occluder]")).not.toBeNull();
    expect(stage.style.getPropertyValue("--page-stage-inset-right")).toBe("438px");
    expect(canvas.scrollLeft).toBeCloseTo(56.6, 6);
    expect(page.getBoundingClientRect().left).toBeCloseTo(11.4, 6); // (1002 - 979.2) / 2
    expect(page.getBoundingClientRect().top).toBe(84);
  });

  it("does not re-centre when the panel docks after the user has scrolled", async () => {
    const { canvas, stage } = await mount("molecule-drawing");
    canvas.scrollLeft = 25;
    await act(async () => canvas.dispatchEvent(new Event("scroll")));
    await command(PLUGIN_DIAGNOSTICS_COMMAND_ID);
    expect(container.querySelector("[data-canvas-occluder]")).not.toBeNull();
    expect(stage.style.getPropertyValue("--page-stage-inset-right")).toBe("0px");
    expect(canvas.scrollLeft).toBe(25);
  });

  it("does not re-centre when the panel docks after the user has zoomed", async () => {
    const { canvas, stage, zoom } = await mount("molecule-drawing");
    await command("view.zoomIn");
    expect(zoom()).toBe("125%");
    const scrollLeft = canvas.scrollLeft;
    await command(PLUGIN_DIAGNOSTICS_COMMAND_ID);
    expect(stage.style.getPropertyValue("--page-stage-inset-right")).toBe("0px");
    expect(canvas.scrollLeft).toBe(scrollLeft);
  });

  it("leaves a build without the profile at 100% with no stage inset", async () => {
    const { canvas, stage, zoom } = await mount(undefined);
    expect(Number(stage.style.getPropertyValue("--page-scale"))).toBe(1);
    expect(zoom()).toBe("100%");
    await command(PLUGIN_DIAGNOSTICS_COMMAND_ID);
    expect(container.querySelector("[data-canvas-occluder]")).not.toBeNull();
    expect(stage.style.getPropertyValue("--page-stage-inset-right")).toBe("");
    expect(canvas.scrollLeft).toBe(0);
  });
});
