// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginCanvasOverlayContributionSchema } from "@chemdraft/plugin-api";
import { DOCUMENT_FILE_DRAG_EVENT } from "../imageDrop/dropPosition";
import { attachmentOverlayAt, useAttachmentDrops } from "./attachmentDrop";
import { OverlayAttachmentRegistry } from "./overlayAttachmentRegistry";

const native = vi.hoisted(() => ({ desktop: true, drag: undefined as ((event: { payload: unknown }) => void) | undefined }));
vi.mock("../window-manager", async original => ({ ...await original<typeof import("../window-manager")>(), isDesktopRuntime: () => native.desktop }));
vi.mock("../window-manager/tauriEvents", async original => ({ ...await original<typeof import("../window-manager/tauriEvents")>(),
  listenCurrentWindowEvent: async (name: string, handler: (event: { payload: unknown }) => void) => {
    if (name === DOCUMENT_FILE_DRAG_EVENT) native.drag = handler;
    return () => { native.drag = undefined; };
  } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const overlayId = "overlay.chat.main";
const overlay = PluginCanvasOverlayContributionSchema.parse({ id: overlayId, title: "Chat", icon: "data:image/png;base64,AA==",
  commandId: "plugin.chat.send", attachments: { kinds: ["text"] }, prompt: { kind: "prompt", id: "message", commandId: "plugin.chat.send" } });
let container: HTMLDivElement;
let root: Root;
let registry: OverlayAttachmentRegistry;
let targetAt: ReturnType<typeof useAttachmentDrops>;
function Harness() { targetAt = useAttachmentDrops(registry); return null; }

/** jsdom has no layout: x below 200 is the window's inside, 200 to 300 a panel over it, the rest the page. */
const at = vi.fn((x: number) => container.querySelector(x < 200 ? ".inside" : x < 300 ? ".panel" : ".page")!);
const dropping = () => registry.get(overlayId)!.getSnapshot().dropping;
const drag = (payload: unknown) => native.drag!({ payload });
async function mount(desktop: boolean) {
  native.desktop = desktop;
  await act(async () => root.render(<Harness />));
}

beforeEach(() => {
  container = document.createElement("div");
  container.innerHTML = `<div data-attachments="${overlayId}" data-expanded="true"><textarea class="inside"></textarea></div>
    <div class="panel"></div><div class="page"></div>`;
  document.body.append(container);
  const rootNode = document.createElement("div");
  container.append(rootNode);
  root = createRoot(rootNode);
  registry = new OverlayAttachmentRegistry(() => [{ pluginId: "org.test.chat", overlay }],
    async ({ name }) => ({ ok: true, file: { name, kind: "text", byteSize: 1, payload: { kind: "text", text: "x" } } }));
  registry.get(overlayId);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: at });
  at.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.deleteProperty(document, "elementFromPoint");
  vi.unstubAllGlobals();
});

describe("which window takes a drop", () => {
  it("is the overlay only where it is on top, open, and its plugin takes files", () => {
    expect(attachmentOverlayAt({ x: 10, y: 10 })).toBe(overlayId);
    expect(attachmentOverlayAt({ x: 250, y: 10 })).toBeUndefined();
    expect(attachmentOverlayAt({ x: 400, y: 10 })).toBeUndefined();
    expect(attachmentOverlayAt(undefined)).toBeUndefined();
    expect(attachmentOverlayAt({ x: 10, y: 10 }, {})).toBeUndefined();
    const widget = container.querySelector<HTMLElement>("[data-attachments]")!;
    widget.dataset.expanded = "false";
    expect(attachmentOverlayAt({ x: 10, y: 10 })).toBeUndefined();
    widget.dataset.expanded = "true";
    delete widget.dataset.attachments;
    expect(attachmentOverlayAt({ x: 10, y: 10 })).toBeUndefined();
  });

  it("is decided by the drop's own point, with no drag before it", async () => {
    await mount(true);
    targetAt({ x: 10, y: 10 })!([{ name: "a.txt", size: async () => 1, read: async () => new Uint8Array(1) }]);
    expect(registry.get(overlayId)!.getSnapshot().items.map(item => item.name)).toEqual(["a.txt"]);
    drag({ phase: "over", position: { x: 10, y: 10 }, units: "css" });
    expect(targetAt({ x: 400, y: 10 })).toBeUndefined();
    expect(dropping()).toBe(false);
  });
});

describe("the highlight", () => {
  it.each([
    ["macOS and Linux", { x: 180, y: 90 }, "css", 1.5],
    ["Windows at 150% scaling", { x: 270, y: 135 }, "physical", 1.5]
  ])("follows native drags in the units of %s", async (_name, position, units, ratio) => {
    vi.stubGlobal("devicePixelRatio", ratio);
    await mount(true);
    drag({ phase: "over", position, units });
    expect(at).toHaveBeenLastCalledWith(180, 90);
    expect(dropping()).toBe(true);
    drag({ phase: "over", position: { x: 600, y: 90 }, units });
    expect(dropping()).toBe(false);
    drag({ phase: "over", position, units });
    drag({ phase: "end" });
    expect(dropping()).toBe(false);
  });

  it("ends on a drop anywhere and on the next pointer event, when the end was lost", async () => {
    await mount(true);
    const over = () => { drag({ phase: "over", position: { x: 10, y: 10 }, units: "css" }); expect(dropping()).toBe(true); };
    over();
    targetAt({ x: 10, y: 10 });
    expect(dropping()).toBe(false);
    for (const type of ["pointermove", "pointerdown", "pointerover"]) {
      over();
      container.querySelector(".inside")!.dispatchEvent(new Event(type, { bubbles: true }));
      expect(dropping()).toBe(false);
    }
    over();
    drag({ phase: "sideways" });
    expect(dropping()).toBe(true);
    await act(async () => root.unmount());
    expect(dropping()).toBe(false);
    root = createRoot(container.appendChild(document.createElement("div")));
  });

  it("follows browser drags that carry files, and no others", async () => {
    await mount(false);
    const fire = (type: string, x: number, types: string[], extra: object = {}) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 10, ...extra });
      Object.defineProperty(event, "dataTransfer", { value: { types } });
      container.querySelector(".inside")!.dispatchEvent(event);
    };
    fire("dragover", 10, ["text/plain"]);
    expect(dropping()).toBe(false);
    fire("dragover", 10, ["Files"]);
    expect(dropping()).toBe(true);
    fire("dragleave", 20, ["Files"]);
    expect(dropping()).toBe(true);
    fire("dragleave", 0, ["Files"]);
    expect(dropping()).toBe(false);
    fire("dragover", 10, ["Files"]);
    fire("dragover", 250, ["Files"]);
    expect(dropping()).toBe(false);
    expect(native.drag).toBeUndefined();
  });
});
