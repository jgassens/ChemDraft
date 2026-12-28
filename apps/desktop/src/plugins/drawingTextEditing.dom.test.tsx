// @vitest-environment jsdom
// A plugin's open with the keyboard, asked while a rotate or stretch box is open in the drawing: the box
// is no text edit to protect (the open ends it), every other text edit still is. Real boxes, real host.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import type { ObjectResizeInputState, RotationInputState } from "../documentWindow/types/gestureStateTypes";
import { ObjectResizeInputPopover, RotationInputPopover } from "../documentWindow/canvas/transformControls";
import { overlayBridgeHarness, testOverlay } from "../testSupport/overlayWindowHarness";
import { drawingTextEditing } from "./drawingTextEditing";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = { pluginId: "org.example.a", overlayId: "overlay.a.chat" };
const document_ = { id: "document-1" } as unknown as ChemDraftDocument;
const noop = () => undefined;
const rotation: RotationInputState =
  { kind: "z", objectId: "m", targetLabel: "selected molecule", startDocument: document_, draftZDegrees: "0", homeZDegrees: "0" };
const resize: ObjectResizeInputState = {
  objectId: "m", targetLabel: "selected molecule", corner: "bottom-right", startDocument: document_,
  draftXPercent: "100", draftYPercent: "100", homeXPercent: "100", homeYPercent: "100"
};

describe("a plugin's open with the keyboard, over the drawing's text edits", () => {
  let container: HTMLDivElement;
  let canvas: HTMLDivElement;
  let outside: HTMLDivElement;
  let root: Root | undefined;
  let stops: (() => void)[];

  const flush = () => act(async () => { await new Promise<void>((done) => setTimeout(done, 0)); });
  const mount = async (element: ReturnType<typeof createElement>) => {
    root = createRoot(canvas);
    await act(async () => root!.render(element));
  };
  /** The host as MainWindow joins it: the drawing's text edit is `drawingTextEditing` over the real page. */
  const setup = (textObjectOpen = false) => {
    const harness = overlayBridgeHarness([{ pluginId: A.pluginId, overlay: testOverlay(A.overlayId) }]);
    harness.context.canvasTextEditing = () => drawingTextEditing(textObjectOpen, document.activeElement, canvas);
    stops.push(harness.host.start());
    return harness;
  };
  const askToOpen = async (harness: ReturnType<typeof setup>) => {
    harness.runtime.requestOpen(A.overlayId, true);
    await flush();
    return harness.opened.map((entry) => entry.focus);
  };

  beforeEach(() => {
    stops = [];
    container = document.createElement("div");
    canvas = document.createElement("div");
    outside = document.createElement("div");
    container.append(canvas, outside);
    document.body.append(container);
  });

  afterEach(async () => {
    const current = root;
    root = undefined;
    if (current) await act(async () => current.unmount());
    stops.forEach((stop) => stop());
    container.remove();
    await flush();
  });

  it.each([
    ["rotate", createElement(RotationInputPopover, { input: rotation, onKeep: noop, onHome: noop, onCancel: noop, onChange: noop })],
    ["stretch", createElement(ObjectResizeInputPopover, { input: resize, onKeep: noop, onHome: noop, onCancel: noop, onChange: noop })]
  ])("an open %s box does not hold the keyboard back", async (_kind, box) => {
    await mount(createElement("div", { className: "object-transform-input-layer" }, box));
    const field = canvas.querySelector("input")!;
    field.focus();
    expect(document.activeElement).toBe(field);
    expect(await askToOpen(setup())).toEqual([true]);
  });

  it.each(["textarea", "contenteditable"])("a focused %s in the drawing keeps the keyboard", async (kind) => {
    const field = document.createElement(kind === "textarea" ? "textarea" : "div");
    if (kind === "contenteditable") {
      field.setAttribute("contenteditable", "true");
      // jsdom does not compute isContentEditable.
      Object.defineProperty(field, "isContentEditable", { value: true });
    }
    field.tabIndex = 0;
    canvas.append(field);
    field.focus();
    expect(document.activeElement).toBe(field);
    expect(await askToOpen(setup())).toEqual([false]);
  });

  it("an open text object keeps the keyboard, whatever has the focus", async () => {
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
    expect(await askToOpen(setup(true))).toEqual([false]);
  });

  it("a focused input outside the drawing, and none focused, take no keyboard from anything", async () => {
    const field = document.createElement("input");
    outside.append(field);
    field.focus();
    expect(document.activeElement).toBe(field);
    expect(await askToOpen(setup())).toEqual([true]);
    field.blur();
    expect(drawingTextEditing(false, null, canvas)).toBe(false);
  });
});
