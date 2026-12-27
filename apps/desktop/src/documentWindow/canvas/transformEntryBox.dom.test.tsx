// @vitest-environment jsdom
// The two number boxes in the page: kept inside the visible drawing area, and a floating window over
// an open box hides until the entry ends. jsdom has no layout, so the geometry is a small model: the
// canvas, the object's frame and the box (which the CSS centers on the frame and which the placement
// shifts through two style variables, read back here the way the stylesheet reads them).
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import type { ObjectResizeInputState, RotationInputState } from "../types/gestureStateTypes";
import { ObjectResizeInputPopover, RotationInputPopover } from "./transformControls";
import { endTransformEntriesBeforeWindowOpens, registerTransformEntryEnder } from "../../transformEntryHold";
import { tauriOverlayHostTransport } from "../../plugins/overlayWindowBridge";

const native = vi.hoisted(() => ({
  tauri: true,
  invoke: vi.fn(),
  coverage: undefined as unknown as (args: unknown) => unknown
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.tauri, invoke: native.invoke }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOX = { width: 120, height: 28 };
const geo = {
  canvas: { left: 100, top: 50, width: 800, height: 600 },
  layer: { left: 400, top: 300, width: 100, height: 100 },
  window: { screenX: 0, screenY: 0 }
};
const rect = (left: number, top: number, width: number, height: number) =>
  ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) });
const shiftOf = (form: HTMLElement, name: string) => parseFloat(form.style.getPropertyValue(name)) || 0;
/** The CSS: the rotate box 12 px above the frame, the stretch box 8 px below it, both centered, plus the shift. */
function boxRect(form: HTMLElement) {
  const { layer } = geo;
  const left = layer.left + layer.width / 2 - BOX.width / 2 + shiftOf(form, "--cd-entry-shift-x");
  const top = (form.hasAttribute("data-scale-input-popover") ? layer.top + layer.height + 8 : layer.top - 12 - BOX.height)
    + shiftOf(form, "--cd-entry-shift-y");
  return rect(left, top, BOX.width, BOX.height);
}
/** The visible drawing area (no scrollbars here; rulers take 32 px). */
const area = (rulers = false) => ({
  left: geo.canvas.left + (rulers ? 32 : 0), top: geo.canvas.top + (rulers ? 32 : 0),
  right: geo.canvas.left + geo.canvas.width, bottom: geo.canvas.top + geo.canvas.height
});
const form = () => document.querySelector<HTMLFormElement>("form")!;

const originals = new Map<string, PropertyDescriptor | undefined>();
function defineOnElements(name: string, get: (element: HTMLElement) => unknown) {
  originals.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get() { return get(this as HTMLElement); } });
}

let frameCallbacks: Map<number, FrameRequestCallback>;
let nextFrame: number;
/** Runs the frames asked for so far, `count` times over. */
async function frames(count = 1) {
  for (let turn = 0; turn < count; turn++) {
    const due = [...frameCallbacks];
    frameCallbacks.clear();
    await act(async () => { due.forEach(([, callback]) => callback(0)); });
  }
}
const flush = () => act(async () => { await new Promise<void>((done) => setTimeout(done, 0)); });

let serial = 0;
const startDocument = () => ({ id: `document-${++serial}` }) as unknown as ChemDraftDocument;
const rotationInput = (document = startDocument(), draft = "0"): RotationInputState =>
  ({ kind: "z", objectId: "m", targetLabel: "selected molecule", startDocument: document, draftZDegrees: draft, homeZDegrees: "0" });
const resizeInput = (document = startDocument(), draft = "100"): ObjectResizeInputState =>
  ({ objectId: "m", targetLabel: "selected molecule", corner: "bottom-right", startDocument: document,
    draftXPercent: draft, draftYPercent: draft, homeXPercent: "100", homeYPercent: "100" });
const noop = () => undefined;

function Box({ kind, input, rulers = false }: { kind: "rotate" | "stretch"; input: RotationInputState | ObjectResizeInputState; rulers?: boolean }) {
  return createElement("div", { className: `canvas-region${rulers ? " rulers-visible" : ""}` },
    createElement("div", { className: "object-transform-input-layer" }, kind === "rotate"
      ? createElement(RotationInputPopover, { input: input as RotationInputState, onKeep: noop, onHome: noop, onCancel: noop, onChange: noop })
      : createElement(ObjectResizeInputPopover, { input: input as ObjectResizeInputState, onKeep: noop, onHome: noop, onCancel: noop, onChange: noop })));
}

describe("the rotate and stretch boxes in the page", () => {
  let container: HTMLDivElement;
  let root: Root | undefined;
  let log: string[];

  const mount = async (element: ReturnType<typeof createElement>, strict = false) => {
    root = createRoot(container);
    await act(async () => root!.render(strict ? createElement(StrictMode, null, element) : element));
  };
  const rerender = (element: ReturnType<typeof createElement>) => act(async () => root!.render(element));
  const unmount = async () => {
    const current = root;
    root = undefined;
    if (current) await act(async () => current.unmount());
    await flush();
  };
  const calls = (command: string) => native.invoke.mock.calls.filter(([name]) => name === command);
  const hides = () => calls("suspend_toolset_windows").filter(([, args]) => (args as { suspended: boolean }).suspended).length;
  const restores = () => calls("suspend_toolset_windows").filter(([, args]) => !(args as { suspended: boolean }).suspended).length;
  /** A toolbar over the part of the page where the rotate box opens (client 390..510 x 260..288). */
  const toolbarOverTheBox = () => ({ x: 380, y: 250, width: 100, height: 60 });
  const reading = (rects: { x: number; y: number; width: number; height: number }[], extra: object = {}) => ({
    documentFrame: { x: 0, y: 0, width: 1000, height: 700 }, webviewOffset: [0, 0], screenUnitsPerCssPixel: 1,
    // The client area is the page: as many native units as the page has CSS pixels, no menu bar inside it.
    clientSize: [window.innerWidth, window.innerHeight],
    coveringRects: rects, positionsKnown: true, ...extra
  });

  beforeEach(() => {
    serial = 0;
    log = [];
    native.tauri = true;
    native.coverage = () => reading([]);
    native.invoke.mockReset().mockImplementation(async (command: string, args?: unknown) => {
      if (command === "document_canvas_occlusion") return native.coverage(args);
      return undefined;
    });
    frameCallbacks = new Map();
    nextFrame = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frameCallbacks.set(++nextFrame, callback); return nextFrame; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => { frameCallbacks.delete(id); });
    originals.clear();
    geo.canvas = { left: 100, top: 50, width: 800, height: 600 };
    geo.layer = { left: 400, top: 300, width: 100, height: 100 };
    const original = HTMLElement.prototype.getBoundingClientRect;
    originals.set("getBoundingClientRect", { value: original, configurable: true, writable: true });
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.classList.contains("canvas-region")) return rect(geo.canvas.left, geo.canvas.top, geo.canvas.width, geo.canvas.height);
      if (this.classList.contains("object-transform-input-layer")) return rect(geo.layer.left, geo.layer.top, geo.layer.width, geo.layer.height);
      if (this instanceof HTMLFormElement) return boxRect(this);
      return rect(0, 0, 0, 0);
    };
    defineOnElements("clientWidth", (element) => element.classList.contains("canvas-region") ? geo.canvas.width : 0);
    defineOnElements("clientHeight", (element) => element.classList.contains("canvas-region") ? geo.canvas.height : 0);
    defineOnElements("offsetWidth", (element) => element instanceof HTMLFormElement ? BOX.width : 0);
    defineOnElements("offsetHeight", (element) => element instanceof HTMLFormElement ? BOX.height : 0);
    defineOnElements("offsetParent", (element) => element.parentElement);
    vi.spyOn(window, "screenX", "get").mockImplementation(() => geo.window.screenX);
    vi.spyOn(window, "screenY", "get").mockImplementation(() => geo.window.screenY);
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(async () => {
    await unmount();
    container.remove();
    const original = originals.get("getBoundingClientRect");
    if (original) HTMLElement.prototype.getBoundingClientRect = original.value;
    for (const [name, descriptor] of originals) {
      if (name === "getBoundingClientRect") continue;
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("placement inside the visible drawing area", () => {
    const expectInside = (rulers = false) => {
      const box = boxRect(form());
      const visible = area(rulers);
      expect(box.left).toBeGreaterThanOrEqual(visible.left - 0.01);
      expect(box.top).toBeGreaterThanOrEqual(visible.top - 0.01);
      expect(box.right).toBeLessThanOrEqual(visible.right + 0.01);
      expect(box.bottom).toBeLessThanOrEqual(visible.bottom + 0.01);
    };

    it.each(["rotate", "stretch"] as const)("a %s box with room is not touched at all: no shift, no mark", async (kind) => {
      await mount(createElement(Box, { kind, input: kind === "rotate" ? rotationInput() : resizeInput() }));
      expect(form().getAttribute("style") ?? "").not.toContain("--cd-entry-shift");
      expect(form().hasAttribute("data-entry-placement")).toBe(false);
    });

    // One object near each edge of the visible area; the object is 100 x 100.
    it.each([
      ["top", { left: 400, top: 60 }],
      ["bottom", { left: 400, top: 540 }],
      ["left", { left: 90 + 20, top: 300 }],
      ["right", { left: 900 - 40, top: 300 }],
      ["top-left corner", { left: 100, top: 50 }],
      ["bottom-right corner", { left: 850, top: 590 }]
    ])("both boxes stay completely inside at the %s", async (_edge, at) => {
      for (const kind of ["rotate", "stretch"] as const) {
        geo.layer = { ...geo.layer, ...at };
        await mount(createElement(Box, { kind, input: kind === "rotate" ? rotationInput() : resizeInput() }));
        expectInside();
        await unmount();
      }
    });

    it("goes to the other side of the object first (the rotate box at the top edge)", async () => {
      geo.layer = { left: 400, top: 60, width: 100, height: 100 }; // the box would start at 20, above the canvas
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      const box = boxRect(form());
      expect(form().dataset.entryPlacement).toBe("flipped");
      expect(box.top).toBe(geo.layer.top + geo.layer.height + 12);
      expect(box.left).toBe(390); // still centered on the object
    });

    it("then moves in as far as needed (an object as tall as the area, at the left edge)", async () => {
      geo.layer = { left: 100, top: 50, width: 30, height: 600 };
      await mount(createElement(Box, { kind: "stretch", input: resizeInput() }));
      expect(form().dataset.entryPlacement).toBe("moved");
      expectInside();
      expect(boxRect(form()).left).toBe(100);
    });

    it("keeps clear of the rulers", async () => {
      // The rotate box starts at 62: below the canvas top (50), but under a 32 px ruler (visible from 82).
      geo.layer = { left: 400, top: 102, width: 100, height: 100 };
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      expect(form().hasAttribute("data-entry-placement")).toBe(false);
      await unmount();
      await mount(createElement(Box, { kind: "rotate", input: rotationInput(), rulers: true }));
      expect(form().dataset.entryPlacement).toBe("flipped");
      expectInside(true);
    });

    it("follows a scroll without remounting it, and without moving the focus or the caret", async () => {
      geo.layer = { left: 400, top: 300, width: 100, height: 100 };
      await mount(createElement(Box, { kind: "rotate", input: rotationInput(startDocument(), "123456") }));
      await flush();
      const element = form();
      const input = element.querySelector<HTMLInputElement>("input")!;
      input.focus();
      input.setSelectionRange(2, 4);
      const added = vi.fn();
      const observer = new MutationObserver(added);
      observer.observe(container, { childList: true, subtree: true });
      // Scroll the object up under the top edge and on past it.
      for (const top of [200, 120, 60, 10, -30, -200]) {
        geo.layer = { ...geo.layer, top };
        await frames();
        expect(form()).toBe(element); // the same element: nothing remounted
        expectInside();
        expect(document.activeElement).toBe(input);
        expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4]);
        expect(input.value).toBe("123456");
      }
      observer.takeRecords();
      expect(added).not.toHaveBeenCalled();
      observer.disconnect();
      // Scrolled back, the box is exactly where it opens again.
      geo.layer = { ...geo.layer, top: 300 };
      await frames();
      expect(element.getAttribute("style") ?? "").not.toContain("--cd-entry-shift");
      expect(element.hasAttribute("data-entry-placement")).toBe(false);
    });

    it("follows a zoom and a shorter then taller canvas without remounting the typed input", async () => {
      await mount(createElement(Box, { kind: "stretch", input: resizeInput(startDocument(), "150") }));
      const element = form();
      const input = element.querySelector<HTMLInputElement>("input")!;
      input.focus();
      input.setSelectionRange(1, 3);
      expect(element.hasAttribute("data-entry-placement")).toBe(false);
      // Zoomed in: the object is larger and the stretch box under it would end past the canvas (650).
      geo.layer = { left: 400, top: 300, width: 100, height: 330 };
      await frames();
      expectInside();
      expect(element.dataset.entryPlacement).toBeDefined();
      // The window is made shorter, so the canvas's bottom edge moves up.
      geo.layer = { left: 400, top: 100, width: 100, height: 100 };
      geo.canvas = { ...geo.canvas, height: 150 };
      await frames();
      expectInside();
      expect(form()).toBe(element);
      expect(input.value).toBe("150");
      expect(document.activeElement).toBe(input);
      expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
      geo.canvas = { ...geo.canvas, height: 400 };
      await frames();
      expectInside();
      expect(form()).toBe(element);
      expect(input.value).toBe("150");
      expect(document.activeElement).toBe(input);
      expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
    });

    it("follows the object while a preview moves it", async () => {
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      geo.layer = { left: 850, top: 300, width: 100, height: 100 }; // the rotation moved the object to the right edge
      await frames();
      expectInside();
      expect(form().dataset.entryPlacement).toBe("moved");
    });

    it("a box wider than the area is pinned to its left edge, never shrunk", async () => {
      geo.canvas = { left: 100, top: 50, width: 80, height: 600 };
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      expect(boxRect(form()).left).toBe(100);
      expect(boxRect(form()).width).toBe(120);
    });

    it("works in the browser build too, with no native call", async () => {
      native.tauri = false;
      geo.layer = { left: 400, top: 60, width: 100, height: 100 };
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      expectInside();
      geo.layer = { left: 400, top: 20, width: 100, height: 100 };
      await frames();
      expectInside();
      await unmount();
      expect(native.invoke).not.toHaveBeenCalled();
    });

    it("a stray frame loop never outlives the box", async () => {
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      expect(frameCallbacks.size).toBe(1);
      await unmount();
      expect(frameCallbacks.size).toBe(0);
    });
  });

  describe("floating windows over an open box", () => {
    it("covered when it opens: one hide, with the toolbars included in the reading", async () => {
      native.coverage = () => reading([toolbarOverTheBox()]);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(calls("document_canvas_occlusion")).toEqual([["document_canvas_occlusion", { includeToolbars: true }]]);
      expect(hides()).toBe(1);
      expect(restores()).toBe(0);
    });

    it("not covered: nothing is hidden, whichever windows are open elsewhere", async () => {
      native.coverage = () => reading([{ x: 0, y: 0, width: 80, height: 700 }, { x: 600, y: 400, width: 200, height: 200 }]);
      await mount(createElement(Box, { kind: "stretch", input: resizeInput() }));
      await flush();
      expect(calls("document_canvas_occlusion")).toHaveLength(1);
      expect(hides()).toBe(0);
      await unmount();
      expect(restores()).toBe(0);
    });

    it("the stretch box is read the same way", async () => {
      native.coverage = () => reading([{ x: 380, y: 405, width: 100, height: 60 }]); // below the object
      await mount(createElement(Box, { kind: "stretch", input: resizeInput() }));
      await flush();
      expect(hides()).toBe(1);
    });

    it("unknown positions, and a failed reading, count as covered", async () => {
      native.coverage = () => reading([], { positionsKnown: false });
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(1);
      await unmount();
      expect(restores()).toBe(1);
      native.invoke.mockClear();
      native.coverage = () => { throw new Error("Could not read canvas window geometry"); };
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(1);
    });

    it("the box never waits: it is open and typed into before any native answer", async () => {
      native.invoke.mockImplementation(() => new Promise(() => undefined)); // Rust never answers
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      const input = form().querySelector("input")!;
      expect(input).not.toBeNull();
      expect(input.value).toBe("0");
      expect(form().getAttribute("aria-label")).toBe("selected molecule rotation entry");
      await unmount();
    });

    it("a box that moves onto a window later is hidden then, once", async () => {
      let covered = false;
      native.coverage = () => reading(covered ? [toolbarOverTheBox()] : []);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(0);
      // A scroll moves the object; the toolbar lies where the box is now.
      covered = true;
      geo.layer = { ...geo.layer, left: 410 };
      await frames();
      await flush();
      expect(hides()).toBe(1);
      geo.layer = { ...geo.layer, left: 420 };
      await frames();
      await flush();
      expect(hides()).toBe(1);
      expect(calls("document_canvas_occlusion")).toHaveLength(2); // hidden for good: no more readings
    });

    it("a toolbar the person drags over the open box is left alone", async () => {
      let covered = false;
      native.coverage = () => reading(covered ? [toolbarOverTheBox()] : []);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      covered = true; // dragged over the box; the box itself did not move
      await frames(3);
      await flush();
      expect(calls("document_canvas_occlusion")).toHaveLength(1);
      expect(hides()).toBe(0);
    });

    it("the document window moving or resizing is a change of place too", async () => {
      let covered = false;
      native.coverage = () => reading(covered ? [toolbarOverTheBox()] : []);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      covered = true;
      geo.window = { screenX: 40, screenY: 12 };
      await frames();
      await flush();
      expect(hides()).toBe(1);
      geo.window = { screenX: 0, screenY: 0 };
    });

    it("typing is no new entry: one hide for the whole entry, however much is typed", async () => {
      native.coverage = () => reading([toolbarOverTheBox()]);
      const document = startDocument();
      await mount(createElement(Box, { kind: "rotate", input: rotationInput(document, "") }));
      await flush();
      for (const text of ["4", "45", "45.", "45.5", "-45.5"]) {
        await rerender(createElement(Box, { kind: "rotate", input: rotationInput(document, text) }));
        await frames();
      }
      await flush();
      expect(hides()).toBe(1);
      expect(restores()).toBe(0);
      expect(calls("document_canvas_occlusion")).toHaveLength(1);
    });

    it("typing is no new entry when nothing covers the box either: one reading, never one per keystroke", async () => {
      const document = startDocument();
      await mount(createElement(Box, { kind: "stretch", input: resizeInput(document, "100") }));
      await flush();
      for (const text of ["1", "12", "125"]) {
        await rerender(createElement(Box, { kind: "stretch", input: resizeInput(document, text) }));
        await frames();
        await flush();
      }
      expect(calls("document_canvas_occlusion")).toHaveLength(1);
      expect(hides()).toBe(0);
    });

    it("React StrictMode, which runs effects twice, hides once and reads once", async () => {
      native.coverage = () => reading([toolbarOverTheBox()]);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }), true);
      await flush();
      expect(calls("document_canvas_occlusion")).toHaveLength(1);
      expect(hides()).toBe(1);
      await unmount();
      expect(restores()).toBe(1);
    });

    it("a covered box restores exactly once when it closes", async () => {
      native.coverage = () => reading([toolbarOverTheBox()]);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(1);
      await unmount();
      expect(restores()).toBe(1);
      await unmount();
      expect(restores()).toBe(1);
    });

    it("an acquisition that answers only after the box has closed is released when it answers", async () => {
      let answer!: () => void;
      native.invoke.mockImplementation(async (command: string, args?: { suspended?: boolean }) => {
        if (command === "document_canvas_occlusion") return reading([toolbarOverTheBox()]);
        if (command === "suspend_toolset_windows" && args?.suspended) await new Promise<void>((done) => { answer = done; });
        return undefined;
      });
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(1);
      await unmount();
      expect(restores()).toBe(0); // nothing to release until Rust answers
      answer();
      await flush();
      expect(restores()).toBe(1);
    });

    it("an error while acquiring leaves the box working, and nothing to release", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      native.invoke.mockImplementation(async (command: string, args?: { suspended?: boolean }) => {
        if (command === "document_canvas_occlusion") return reading([toolbarOverTheBox()]);
        if (command === "suspend_toolset_windows" && args?.suspended) throw new Error("Quit is in progress");
        return undefined;
      });
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(1);
      expect(form().querySelector("input")).not.toBeNull();
      await rerender(createElement(Box, { kind: "rotate", input: rotationInput(startDocument(), "3") }));
      await frames();
      await flush();
      await unmount();
      expect(hides()).toBe(2); // the replaced entry is a fresh start; the failed one was not retried
      expect(restores()).toBe(0);
      expect(errors).toHaveBeenCalled();
    });

    it("a second entry in the commit where the first ends keeps the windows hidden: no flash", async () => {
      native.coverage = () => reading([toolbarOverTheBox()]);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(1);
      // Another entry replaces it at once (a new start document, as Rotate Molecule gives).
      await rerender(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(1);
      expect(restores()).toBe(0);
      // The other box (stretch) replaces it in one commit as well.
      await rerender(createElement(Box, { kind: "stretch", input: resizeInput() }));
      await flush();
      expect(hides()).toBe(1);
      expect(restores()).toBe(0);
      await unmount();
      expect(restores()).toBe(1);
    });

    it("the page going away restores the windows once", async () => {
      native.coverage = () => reading([toolbarOverTheBox()]);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(1);
      window.dispatchEvent(new Event("pagehide"));
      await flush();
      expect(restores()).toBe(1);
      await unmount();
      expect(restores()).toBe(1);
    });

    it("the browser build makes no native call at all", async () => {
      native.tauri = false;
      native.coverage = () => reading([toolbarOverTheBox()]);
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }), true);
      await rerender(createElement(Box, { kind: "stretch", input: resizeInput() }));
      geo.layer = { ...geo.layer, left: 410 };
      await frames(2);
      await unmount();
      expect(native.invoke).not.toHaveBeenCalled();
    });
  });

  describe("before a window opens", () => {
    it("ends the box first (the registered ender), then waits for the windows to be back", async () => {
      native.coverage = () => reading([toolbarOverTheBox()]);
      const order: string[] = [];
      native.invoke.mockImplementation(async (command: string, args?: { suspended?: boolean }) => {
        if (command === "document_canvas_occlusion") return reading([toolbarOverTheBox()]);
        if (command === "suspend_toolset_windows") {
          if (args?.suspended) order.push("hide");
          else { await new Promise((done) => setTimeout(done, 20)); order.push("windows back"); }
        }
        return undefined;
      });
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      const stop = registerTransformEntryEnder(() => { order.push("box ends"); void unmount(); });
      let opening!: Promise<void>;
      await act(async () => {
        opening = Promise.resolve(endTransformEntriesBeforeWindowOpens()).then(() => { order.push("window opens"); });
        await opening;
      });
      stop();
      expect(order).toEqual(["hide", "box ends", "windows back", "window opens"]);
      expect(restores()).toBe(1);
    });

    // The chat window's open, with a real box and the real open call (not a mocked hold).
    const chatOpen = () => tauriOverlayHostTransport().open({ pluginId: "org.example.a", overlayId: "overlay.a.chat" }, "Assistant", true, false);
    const expectOneChatOpen = () => {
      expect(calls("open_plugin_overlay_window")).toEqual([[
        "open_plugin_overlay_window",
        { pluginId: "org.example.a", overlayId: "overlay.a.chat", title: "Assistant", focus: true, fromPlugin: false }
      ]]);
    };

    it("the chat window's open ends a box nothing covers first, and hides nothing", async () => {
      native.coverage = () => reading([]);
      const order: string[] = [];
      native.invoke.mockImplementation(async (command: string) => {
        if (command === "document_canvas_occlusion") return reading([]);
        if (command === "open_plugin_overlay_window") order.push("chat opens");
        return undefined;
      });
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      expect(hides()).toBe(0);
      let gone: Promise<void> | undefined;
      const stop = registerTransformEntryEnder(() => { order.push("box ends"); gone = unmount(); });
      await act(async () => { await chatOpen(); await gone; });
      stop();
      expect(order).toEqual(["box ends", "chat opens"]);
      expect(hides()).toBe(0);
      expect(restores()).toBe(0);
      expect(document.querySelector("form")).toBeNull();
      expectOneChatOpen();
    });

    it("the chat window's open ends a box under a toolbar first and waits for the windows to be back", async () => {
      const order: string[] = [];
      native.invoke.mockImplementation(async (command: string, args?: { suspended?: boolean }) => {
        if (command === "document_canvas_occlusion") return reading([toolbarOverTheBox()]);
        if (command === "suspend_toolset_windows") {
          if (args?.suspended) order.push("hide");
          else { await new Promise((done) => setTimeout(done, 20)); order.push("windows back"); }
        }
        if (command === "open_plugin_overlay_window") order.push("chat opens");
        return undefined;
      });
      await mount(createElement(Box, { kind: "rotate", input: rotationInput() }));
      await flush();
      let gone: Promise<void> | undefined;
      const stop = registerTransformEntryEnder(() => { order.push("box ends"); gone = unmount(); });
      await act(async () => { await chatOpen(); await gone; });
      stop();
      expect(order).toEqual(["hide", "box ends", "windows back", "chat opens"]);
      expect(restores()).toBe(1);
      expect(document.querySelector("form")).toBeNull();
      expectOneChatOpen();
    });

    it("is quick and silent when no box is open", async () => {
      const ender = vi.fn();
      const stop = registerTransformEntryEnder(ender);
      expect(endTransformEntriesBeforeWindowOpens()).toBeUndefined();
      stop();
      expect(ender).toHaveBeenCalledTimes(1);
      expect(native.invoke).not.toHaveBeenCalled();
    });

    it("an ender that fails does not keep the window from opening", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const stop = registerTransformEntryEnder(() => { throw new Error("keep failed"); });
      expect(endTransformEntriesBeforeWindowOpens()).toBeUndefined();
      stop();
      expect(errors).toHaveBeenCalled();
    });
  });

  // The status row (App.css `.status-row`, z-index 1000) is drawn over the bottom of the canvas, up to three
  // lines tall. The box keeps clear of the parts that hold text, not of the empty space between them.
  describe("the status text over the canvas", () => {
    let rows: HTMLElement[] = [];
    afterEach(() => { rows.forEach((row) => row.remove()); rows = []; });

    type Chip = { kind: "message" | "warnings" | "hint" | "stamp"; text: string; at: [number, number, number, number] };
    const place = (element: HTMLElement, at: Chip["at"]) => {
      element.getBoundingClientRect = () => rect(...at) as DOMRect;
      return element;
    };
    /** The row as MainWindow draws it: the status, warnings count and hint in `.status-row-main`, the stamp beside it. */
    function statusRow(chips: Chip[], whole: Chip["at"] = [108, 560, 784, 82]) {
      const row = place(document.createElement("div"), whole);
      row.className = "status-row";
      row.setAttribute("data-status-row", "");
      const main = document.createElement("div");
      main.className = "status-row-main";
      row.append(main);
      for (const chip of chips) {
        const element = document.createElement(chip.kind === "warnings" ? "button" : chip.kind === "stamp" ? "div" : "span");
        element.className = { message: "status-message", warnings: "open-warnings-button", hint: "status-modifier-hint", stamp: "build-stamp" }[chip.kind];
        element.textContent = chip.text;
        place(element, chip.at);
        (chip.kind === "stamp" ? row : main).append(element);
      }
      document.body.append(row);
      rows.push(row);
      return row;
    }
    // The stretch box opens under its object: object 492..592, box 600..628 at x 390..510.
    const stretchAt = (top = 492) => { geo.layer = { left: 400, top, width: 100, height: 100 }; };
    const mountStretch = (rulers = false) => mount(createElement(Box, { kind: "stretch", input: resizeInput(), rulers }));
    const untouched = () => {
      expect(form().getAttribute("style") ?? "").not.toContain("--cd-entry-shift");
      expect(form().hasAttribute("data-entry-placement")).toBe(false);
    };

    it("with no status row the box is where it always was", async () => {
      stretchAt();
      await mountStretch();
      untouched();
      expect(boxRect(form()).top).toBe(600);
    });

    it("text under the normal place: the text's top edge is the bottom of the area, and the box goes to the other side", async () => {
      stretchAt();
      statusRow([{ kind: "message", text: "Rotated 30\u00b0", at: [108, 600, 300, 18] }]);
      await mountStretch();
      expect(form().dataset.entryPlacement).toBe("flipped");
      expect(boxRect(form()).bottom).toBeLessThanOrEqual(600);
      expect(boxRect(form()).top).toBe(456); // the same 8 px from the object, above it
    });

    it("text elsewhere in the row: the box does not move, though the row's empty space reaches under it", async () => {
      stretchAt();
      statusRow([
        { kind: "message", text: "Ready", at: [108, 600, 200, 18] }, // left of the box (390..510)
        { kind: "stamp", text: "Build 12.24", at: [700, 604, 190, 12] } // right of it
      ], [108, 600, 784, 42]);
      await mountStretch();
      untouched();
    });

    it("no text: an empty chip or one of whitespace holds the box back from nothing", async () => {
      stretchAt();
      statusRow([
        { kind: "message", text: "", at: [108, 600, 300, 18] },
        { kind: "hint", text: "  \n ", at: [320, 600, 100, 18] }
      ]);
      await mountStretch();
      untouched();
    });

    it("three lines of status: the chip is taller, and its top edge is what counts", async () => {
      // Box 572..600. One line of text (600..618) only touches it; three lines (588..642) lie under its bottom.
      stretchAt(464);
      const row = statusRow([{ kind: "message", text: "A status that wraps", at: [108, 600, 300, 18] }]);
      await mountStretch();
      untouched();
      expect(boxRect(form()).top).toBe(572);
      // The text wraps to three lines (the chip's top moves up while its bottom stays): the box moves in the
      // frame loop, without being remounted.
      const element = form();
      place(row.querySelector<HTMLElement>(".status-message")!, [108, 564, 300, 54]);
      await frames();
      expect(form()).toBe(element);
      expect(boxRect(element).bottom).toBeLessThanOrEqual(564);
      expect(element.dataset.entryPlacement).toBeDefined();
      // And back to one line: the box is where it opened again.
      place(row.querySelector<HTMLElement>(".status-message")!, [108, 600, 300, 18]);
      await frames();
      untouched();
    });

    it("a wrapped handoff status (separate lines inside the chip) is one part, the chip", async () => {
      stretchAt();
      const row = statusRow([{ kind: "message", text: "", at: [108, 580, 300, 40] }]);
      const message = row.querySelector<HTMLElement>(".status-message")!;
      for (const line of ["First line", "Second line"]) {
        const span = document.createElement("span");
        span.className = "status-message-line";
        span.textContent = line;
        message.append(span);
      }
      await mountStretch();
      expect(boxRect(form()).bottom).toBeLessThanOrEqual(580);
    });

    it("with the rulers on, both limits hold: clear of the rulers and clear of the text", async () => {
      geo.layer = { left: 100, top: 492, width: 100, height: 100 }; // the box starts at x 90: under the vertical ruler
      statusRow([{ kind: "warnings", text: "3 warnings", at: [132, 600, 80, 18] }]);
      await mountStretch(true);
      const box = boxRect(form());
      expect(box.left).toBeGreaterThanOrEqual(132);
      expect(box.top).toBeGreaterThanOrEqual(82);
      expect(box.bottom).toBeLessThanOrEqual(600);
    });
  });
});
