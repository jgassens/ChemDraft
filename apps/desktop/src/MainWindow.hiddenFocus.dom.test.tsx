// @vitest-environment jsdom
// Nothing invisible may take the keyboard: a paste aimed at a hidden file field was dropped as a text
// field's own. Same shared code on macOS, Windows and Linux; the platform is passed in.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { MemoryStorage } from "./testSupport/memoryStorage";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const FOCUSABLE = "a[href], area[href], button, input, select, textarea, iframe, summary, [tabindex], [contenteditable]";

let container: HTMLDivElement;
let root: Root;

describe.each(["macos", "windows", "linux"] as const)("MainWindow keyboard focus on %s", platform => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    HTMLElement.prototype.setPointerCapture ??= () => {};
    HTMLElement.prototype.releasePointerCapture ??= () => {};
    HTMLElement.prototype.hasPointerCapture ??= () => false;
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  async function mount(nativePalette: boolean) {
    await act(async () => root.render(<MainWindow initialDocument={createPhase4Document("Hidden focus")}
      initialActiveToolCommandId="tool.select" initialRulersVisible={false}
      nativePalette={nativePalette} shortcutPlatform={platform} />));
    // jsdom has no layout; give the canvas a size so a press inside it counts as a drawing press.
    const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 1000 });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 800 });
  }

  const tab = () => container.querySelector<HTMLButtonElement>('[role="tab"]')!;
  const plus = () => container.querySelector<HTMLButtonElement>('button[aria-label="New tab"]')!;
  const objects = () => container.querySelectorAll(".page [data-object-id]").length;
  const added = (type: string) => {
    const control = document.createElement("input"); control.type = type; container.append(control);
    return control;
  };

  async function paste(target: Element) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { types: ["text/plain"], getData: () => "Pasted caption" } });
    await act(async () => { target.dispatchEvent(event); });
    return event;
  }

  async function pagePress() {
    const page = container.querySelector(".page")!;
    for (const type of ["pointerdown", "pointerup"]) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
        buttons: type === "pointerdown" ? 1 : 0, clientX: 300, clientY: 300 });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      await act(async () => { page.dispatchEvent(event); });
    }
  }

  async function expectDrawn(event: Event) {
    expect(event.defaultPrevented).toBe(true);
    await act(async () => { await vi.waitFor(() => expect(objects()).toBeGreaterThan(0), { timeout: 5_000 }); });
  }

  it.each([["desktop", true], ["web", false]] as const)("Tab reaches no file field or hidden element in the %s layout", async (_layout, nativePalette) => {
    await mount(nativePalette);
    const fileInputs = [...container.querySelectorAll('input[type="file"]')];
    expect(fileInputs.length).toBeGreaterThanOrEqual(2);
    // What Tab stops on. A browser skips `hidden` and `inert` subtrees; jsdom has no layout to say so.
    const reachable = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)]
      .filter(element => element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[hidden], [inert]"));
    expect(reachable.filter(element => element.matches('input[type="file"]'))).toEqual([]);
    expect(reachable.filter(element => element.closest('[aria-hidden="true"]'))).toEqual([]);
    expect(reachable).toContain(tab());
    expect(reachable).toContain(plus());
  });

  it.each([["a tab button", tab], ["the + button", plus]] as const)("a paste on %s reaches the drawing", async (_name, button) => {
    await mount(true);
    button().focus();
    expect(document.activeElement).toBe(button());
    expect(objects()).toBe(0);
    await expectDrawn(await paste(button()));
  });

  // jsdom focuses a hidden field too, so the window's own file field stands for one that got the keyboard.
  it.each([
    ["the open-document field", () => container.querySelector<HTMLInputElement>('input[type="file"]')!],
    ["a checkbox", () => added("checkbox")],
    ["a slider", () => added("range")]
  ] as const)("after a page press from %s a paste reaches the drawing", async (_name, control) => {
    await mount(true);
    const focused = control();
    focused.focus();
    expect(document.activeElement).toBe(focused);
    await pagePress();
    await expectDrawn(await paste(document.activeElement!));
  });

  it("a text field keeps its own paste, also after a page press", async () => {
    await mount(true);
    const field = added("text");
    field.focus();
    await pagePress();
    expect(document.activeElement).toBe(field);
    expect((await paste(field)).defaultPrevented).toBe(false);
    expect(objects()).toBe(0);
  });
});
