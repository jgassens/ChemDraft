// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginCanvasOverlayContributionSchema, type PluginOverlayTranscriptEntry } from "@chemdraft/plugin-api";
import type { OverlayAttachmentsSnapshot } from "../assistantFiles/overlayAttachments";
import type { OverlayAttachmentsPort } from "../assistantFiles/overlayAttachmentsPort";
import { PluginOverlayChat } from "./PluginOverlayChat";
import type { PluginPanelActionHandler } from "./pluginPanelActionTypes";
import type { CanvasOverlayContentSection } from "./pluginCanvasOverlayControls";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const overlay = PluginCanvasOverlayContributionSchema.parse({
  id: "overlay.widget.prompt", title: "Assistant", icon: "data:image/png;base64,AA==",
  commandId: "plugin.widget.submit", defaultCorner: "bottom-right",
  prompt: { kind: "prompt", id: "message", commandId: "plugin.widget.submit", label: "Message", maxLength: 200 }
});
const prompt: CanvasOverlayContentSection = {
  ...overlay.prompt,
  select: { id: "ai", label: "AI", value: "claude", options: [{ value: "claude", label: "Claude Code" }, { value: "codex", label: "Codex" }] },
  secondSelect: { id: "effort", label: "Effort", value: "high", commandId: "plugin.widget.effort",
    options: [{ value: "medium", label: "Medium effort" }, { value: "high", label: "High effort" }, { value: "max", label: "Extra high effort" }] }
} as CanvasOverlayContentSection;

/** A subscribe-and-get pair keyed by overlay id, the shape the chat reads its live data through. */
class FakeSource<T> {
  readonly values = new Map<string, T>();
  readonly listeners = new Set<() => void>();
  readonly get = () => this.values;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  set(value: T) {
    this.values.set(overlay.id, value);
    this.listeners.forEach(listener => listener());
  }
}

const EMPTY_FILES: OverlayAttachmentsSnapshot = { items: [], notAdded: [], notAddedCount: 0, refusals: [], dropping: false };
function fakePort(): OverlayAttachmentsPort & { publish(snapshot: Partial<OverlayAttachmentsSnapshot>): void } {
  let snapshot = EMPTY_FILES;
  const listeners = new Set<() => void>();
  return {
    kinds: ["image", "pdf"],
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    pick: vi.fn(async () => undefined),
    addFiles: vi.fn(),
    remove: vi.fn(),
    dismissNotice: vi.fn(),
    finishRestore: vi.fn(),
    paste: vi.fn(() => "files" as const),
    publish(next) {
      snapshot = { ...snapshot, ...next };
      listeners.forEach(listener => listener());
    }
  };
}

let container: HTMLDivElement;
let root: Root;
let action: ReturnType<typeof vi.fn<PluginPanelActionHandler>>;
let collapse: ReturnType<typeof vi.fn<() => void>>;
let content: FakeSource<readonly CanvasOverlayContentSection[]>;
let transcript: FakeSource<readonly PluginOverlayTranscriptEntry[]>;
type ChatProps = ComponentProps<typeof PluginOverlayChat>;

function props(extra: Partial<ChatProps> = {}): ChatProps {
  return {
    overlay, expanded: true, onAction: action, onCollapse: collapse,
    contentSource: { getCanvasOverlayContents: content.get, subscribeCanvasOverlayContent: content.subscribe },
    transcriptSource: { getCanvasOverlayTranscripts: transcript.get, subscribeCanvasOverlayTranscript: transcript.subscribe },
    ...extra
  };
}
const render = (extra: Partial<ChatProps> = {}) => act(async () => root.render(<PluginOverlayChat {...props(extra)} />));
const textarea = () => container.querySelector("textarea")!;
const list = (label: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
function enterText(value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea(), value);
  textarea().dispatchEvent(new InputEvent("input", { bubbles: true }));
}
const choose = (select: HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
});
const button = (name: string) => [...container.querySelectorAll<HTMLButtonElement>("button")]
  .find(item => (item.getAttribute("aria-label") ?? item.textContent) === name)!;

describe("PluginOverlayChat on its own", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    action = vi.fn<PluginPanelActionHandler>(async () => ({ ok: true }));
    collapse = vi.fn<() => void>();
    content = new FakeSource();
    transcript = new FakeSource();
    content.set([prompt]);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("takes only values, callbacks and subscribe-and-get pairs", async () => {
    const port = fakePort();
    const given = props({ attachments: port, status: "Ready", layoutKey: "390:540:468", documentKey: 3, onStop: () => undefined,
      header: { title: "Drag", onPointerDown: () => undefined } });
    const data = (value: unknown): boolean => value === undefined || typeof value === "function"
      || JSON.stringify(value) === JSON.stringify(structuredClone(value));
    for (const [name, value] of Object.entries(given)) {
      // A source or the port is an object of callbacks and plain data, never a DOM node or a document.
      const fields = value && typeof value === "object" && !(name === "overlay") ? Object.values(value) : [value];
      expect(fields.every(field => !(field instanceof Node) && (typeof field === "function" || data(field))), name).toBe(true);
    }
  });

  it("renders the header, conversation and composer with no page around it", async () => {
    transcript.set([{ role: "user", text: "Draw benzene" }, { role: "assistant", text: "Done." }]);
    await render({ status: "Ready" });
    expect(container.querySelector(".plugin-canvas-overlay-title")!.textContent).toBe("Assistant");
    expect([...container.querySelectorAll(".plugin-canvas-overlay-entry")].map(entry => entry.textContent))
      .toEqual(["You: Draw benzene", "Assistant: Done."]);
    expect(container.querySelector("[role=status]")!.textContent).toBe("Ready");
    expect(textarea().getAttribute("aria-label")).toBe("Message");
    expect(button("Send")).toBeTruthy();
    expect(button("Collapse Assistant")).toBeTruthy();
    // The same parts in the same order as inside the page's box.
    expect([...container.children].map(child => child.className)).toEqual([
      "plugin-canvas-overlay-header", "plugin-canvas-overlay-conversation", "plugin-canvas-overlay-composer"
    ]);
  });

  it("sends the draft with the chosen AI", async () => {
    await render();
    await act(async () => enterText("Draw benzene"));
    await act(async () => button("Send").click());
    expect(action).toHaveBeenCalledWith({ sectionId: "message", control: "prompt", text: "Draw benzene", selected: "claude" });
    expect(textarea().value).toBe("");
  });

  it("stops a running request and keeps the text box focused", async () => {
    const stop = vi.fn();
    await render({ onStop: stop });
    expect(button("Send")).toBeUndefined();
    await act(async () => button("Stop").click());
    expect(stop).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(textarea());
    expect(container.querySelector(".plugin-canvas-overlay-status")!.getAttribute("data-running")).toBe("true");
  });

  it("picks from both lists", async () => {
    await render();
    await choose(list("AI"), "codex");
    expect(action).toHaveBeenLastCalledWith({ sectionId: "message", control: "select", controlId: "ai", selected: "codex" });
    await choose(list("Effort"), "max");
    expect(action).toHaveBeenLastCalledWith({ sectionId: "message", control: "button", controlId: "effort", selected: "max" });
  });

  it("collapses through its callback, from the minus button and from Escape", async () => {
    await render();
    await act(async () => button("Collapse Assistant").click());
    expect(collapse).toHaveBeenCalledTimes(1);
    await act(async () => textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(collapse).toHaveBeenCalledTimes(2);
    // An input method's Escape is the input method's own.
    await act(async () => textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true })));
    await act(async () => button("Collapse Assistant").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(collapse).toHaveBeenCalledTimes(3);
  });

  it("keeps its draft when its props change", async () => {
    await render();
    await act(async () => enterText("Half a request"));
    await render({ status: "Working", layoutKey: "500:600:600", documentKey: 1, finishingInput: true });
    await render({ expanded: false, hidden: true });
    await render({ expanded: true, onStop: () => undefined, initializationError: "Could not open." });
    await act(async () => content.set([{ ...prompt, placeholder: "Ask" } as CanvasOverlayContentSection]));
    expect(textarea().value).toBe("Half a request");
    expect(textarea().placeholder).toBe("Ask");
  });

  it("works its files through the port alone", async () => {
    const port = fakePort();
    await render({ attachments: port });
    await act(async () => button("Add images or documents").click());
    expect(port.pick).toHaveBeenCalledTimes(1);
    await act(async () => port.publish({ items: [{ key: "file-1", name: "spectrum.png", kind: "image", state: "ready", refused: false }],
      blocked: "Wait until the file has been read." }));
    expect(button("Send").title).toBe("Wait until the file has been read.");
    await act(async () => button("Remove spectrum.png").click());
    expect(port.remove).toHaveBeenCalledWith("file-1");
    await act(async () => textarea().dispatchEvent(new Event("paste", { bubbles: true })));
    expect(port.paste).toHaveBeenCalledTimes(1);
    await act(async () => enterText("x"));
    expect(port.dismissNotice).toHaveBeenCalled();
    await act(async () => port.publish({ dropping: true }));
    expect(container.querySelector(".plugin-canvas-overlay-drop")).not.toBeNull();
  });
});
