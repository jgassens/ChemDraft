// @vitest-environment jsdom
// Undo and Redo keys in the browser demo: the page keeps them from the browser, and the app still undoes once.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhase4Document, insertNativeSingleBondMolecule, selectDocumentObjects } from "../documentWorkflow";
import { detectDesktopShortcutPlatform } from "../keyboardShortcuts";
import { MainWindow } from "../MainWindow";
import { MemoryStorage } from "../testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "../window-manager";
import { DemoBar } from "./DemoBar";
import { isMacControlUndoKey, isUndoOrRedoKey, keepUndoKeysInPage } from "./undoKeys";

const demo = vi.hoisted(() => ({ on: true }));
vi.mock("./flag", () => ({ get WEB_DEMO() { return demo.on; } }));
vi.mock("../rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no pointer capture.
Object.assign(HTMLElement.prototype, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });

const PLATFORMS = ["macos", "windows", "linux"] as const;
type Platform = typeof PLATFORMS[number];
const NAVIGATOR_PLATFORM: Record<Platform, string> = { macos: "MacIntel", windows: "Win32", linux: "Linux x86_64" };

interface Keys { readonly name: string; readonly init: KeyboardEventInit }
const MAC_UNDO: Keys[] = [{ name: "Cmd+Z", init: { key: "z", code: "KeyZ", metaKey: true } }];
const MAC_REDO: Keys[] = [{ name: "Shift+Cmd+Z", init: { key: "z", code: "KeyZ", metaKey: true, shiftKey: true } }];
const OTHER_UNDO: Keys[] = [{ name: "Ctrl+Z", init: { key: "z", code: "KeyZ", ctrlKey: true } }];
const OTHER_REDO: Keys[] = [
  { name: "Shift+Ctrl+Z", init: { key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true } },
  { name: "Ctrl+Y", init: { key: "y", code: "KeyY", ctrlKey: true } }
];
const undoKeys = (platform: Platform) => platform === "macos" ? MAC_UNDO : OTHER_UNDO;
const redoKeys = (platform: Platform) => platform === "macos" ? MAC_REDO : OTHER_REDO;
const allKeys = (platform: Platform) => [...undoKeys(platform), ...redoKeys(platform)];

/** Dispatches as a browser does, at the element with the keyboard. */
async function press(target: EventTarget, init: KeyboardEventInit): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

let container: HTMLDivElement, root: Root;

beforeEach(() => {
  demo.on = true;
  vi.stubGlobal("localStorage", new MemoryStorage());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("__WEB_DEMO_LABEL__", "preview");
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("which keys are Undo and Redo", () => {
  const chord = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

  it.each(PLATFORMS)("takes the %s keys and nothing near them", platform => {
    for (const { name, init } of allKeys(platform)) expect(isUndoOrRedoKey(chord(init), platform), name).toBe(true);
    const main = platform === "macos" ? { metaKey: true } : { ctrlKey: true };
    const wrong = platform === "macos" ? { ctrlKey: true } : { metaKey: true };
    for (const init of [
      { key: "z" }, { key: "z", ...wrong }, { key: "z", ...main, altKey: true }, { key: "z", ctrlKey: true, metaKey: true },
      { key: "x", ...main }, { key: "y", ...main, shiftKey: true }
    ]) expect(isUndoOrRedoKey(chord(init), platform), JSON.stringify(init)).toBe(false);
  });

  it("leaves Cmd+Y to the browser on a Mac", () => {
    expect(isUndoOrRedoKey(chord({ key: "y", metaKey: true }), "macos")).toBe(false);
  });

  it.each(PLATFORMS)("detects %s the way the app's shortcuts do", platform => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(NAVIGATOR_PLATFORM[platform]);
    expect(detectDesktopShortcutPlatform()).toBe(platform);
    for (const { name, init } of allKeys(platform)) expect(isUndoOrRedoKey(chord(init)), name).toBe(true);
  });
});

describe("what the page claims", () => {
  let uninstall = () => {};
  beforeEach(() => { uninstall = keepUndoKeysInPage("macos"); });
  afterEach(() => uninstall());
  const cmdZ = MAC_UNDO[0]!.init;
  async function show(node: ReactNode) { await act(async () => root.render(node)); }
  const at = (selector: string) => container.querySelector<HTMLElement>(selector)!;

  it("leaves a text field its own undo, inside a dialog too", async () => {
    const fields = <>
      <input data-field="plain" /><input data-field="number" type="number" /><input data-field="search" type="search" />
      <textarea data-field="area" />
      <div contentEditable suppressContentEditableWarning data-field="editable"><span data-field="inside">text</span></div>
    </>;
    await show(<>{fields}<div role="dialog" aria-modal="true" data-dialog="">{fields}</div></>);
    const found = [...container.querySelectorAll("[data-field]")];
    expect(found).toHaveLength(12);
    for (const field of found) {
      for (const { name, init } of [...MAC_UNDO, ...MAC_REDO]) {
        expect((await press(field, init)).defaultPrevented, `${name} in ${field.outerHTML}`).toBe(false);
      }
    }
  });

  it("claims the keys from controls that have no text to undo", async () => {
    await show(<>
      <button type="button">Tool</button><input type="checkbox" /><input type="range" /><input type="color" />
      <select><option>One</option></select><div contentEditable={false}>fixed</div>
      <div role="dialog" aria-modal="true"><button type="button">OK</button></div>
    </>);
    for (const control of container.querySelectorAll("button, input, select, div")) {
      expect((await press(control, cmdZ)).defaultPrevented, control.outerHTML).toBe(true);
    }
    for (const target of [document.body, document, window]) expect((await press(target, cmdZ)).defaultPrevented).toBe(true);
  });

  it("claims a key that a form stops on its way out, and stops no handler itself", async () => {
    const seen: boolean[] = [];
    await show(<div onKeyDown={() => seen.push(true)}>
      <form onKeyDown={event => event.stopPropagation()}><button type="button">Save</button></form>
      <span tabIndex={0} onKeyDown={event => seen.push(event.defaultPrevented)}>label</span>
    </div>);
    expect((await press(at("button"), cmdZ)).defaultPrevented).toBe(true);
    expect(seen).toEqual([]);
    expect((await press(at("span"), cmdZ)).defaultPrevented).toBe(true);
    // Its own handler and the one around it both ran, and neither saw a canceled key.
    expect(seen).toEqual([false, true]);
  });

  it("cancels only after a window listener that was added later", async () => {
    const seen: boolean[] = [];
    const later = (event: KeyboardEvent) => seen.push(event.defaultPrevented);
    window.addEventListener("keydown", later);
    try {
      expect((await press(document.body, cmdZ)).defaultPrevented).toBe(true);
      expect((await press(document.body, cmdZ)).defaultPrevented).toBe(true);
      expect(seen).toEqual([false, false]);
    } finally { window.removeEventListener("keydown", later); }
  });

  it("claims nothing once removed", async () => {
    uninstall();
    expect((await press(document.body, cmdZ)).defaultPrevented).toBe(false);
  });
});

describe("Undo and Redo keys in the document window", () => {
  const molecules = () => insertNativeSingleBondMolecule(
    insertNativeSingleBondMolecule(createPhase4Document(), { x: 200, y: 200 }), { x: 400, y: 300 });
  async function mount(platform: Platform, source = createPhase4Document()) {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(NAVIGATOR_PLATFORM[platform]);
    await act(async () => root.render(<MainWindow initialDocument={source} initialActiveToolCommandId="tool.select"
      initialPaletteMode="floating" initialCrosshairsVisible={false} initialRulersVisible={false} nativePalette={false}
      shortcutPlatform={platform} />));
  }
  async function command(commandId: string) {
    await act(async () => { window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })); });
    await act(async () => { await vi.dynamicImportSettled(); });
  }
  const drawing = () => container.querySelector(".page")!;
  const objects = () => new Set([...drawing().querySelectorAll("[data-object-id]")].map(node => node.getAttribute("data-object-id"))).size;
  const can = (direction: "undo" | "redo") => container.querySelector(`[data-can-${direction}]`)!.getAttribute(`data-can-${direction}`);
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const canvas = () => container.querySelector<HTMLElement>(".canvas-region")!;
  const toolbarButton = () => container.querySelector<HTMLButtonElement>("[data-toolset-id] button:not(:disabled)")!;
  const menuButton = () => container.querySelector<HTMLButtonElement>('[role="menubar"] button')!;
  const places = (): [string, EventTarget][] => [
    ["the page body", document.body], ["the area around the page", canvas()], ["the page", drawing()],
    ["a toolbar button", toolbarButton()], ["a menu button", menuButton()]
  ];

  it.each(PLATFORMS)("are claimed on %s with nothing to undo, and nothing else happens", async platform => {
    await mount(platform, molecules());
    expect([can("undo"), can("redo")]).toEqual(["false", "false"]);
    const before = { status: status(), drawing: drawing().innerHTML };
    for (const [place, target] of places()) {
      for (const { name, init } of allKeys(platform)) {
        expect((await press(target, init)).defaultPrevented, `${name} on ${place}`).toBe(true);
      }
    }
    expect({ status: status(), drawing: drawing().innerHTML }).toEqual(before);
    expect([can("undo"), can("redo")]).toEqual(["false", "false"]);
  });

  it.each(PLATFORMS)("undo and redo exactly once per press on %s", async platform => {
    const source = molecules();
    await mount(platform, selectDocumentObjects(source, source.pages[0]!.id, [source.pages[0]!.objects.at(-1)!.id]));
    // Two steps of history, two objects to one and then to none, so that one Undo too many would show.
    await press(document.body, { key: "Backspace", code: "Backspace" });
    expect(objects()).toBe(1);
    await command("edit.selectAll");
    await press(document.body, { key: "Backspace", code: "Backspace" });
    expect(objects()).toBe(0);
    for (const [place, target] of places()) {
      for (const undo of undoKeys(platform)) {
        for (const redo of redoKeys(platform)) {
          expect((await press(target, undo.init)).defaultPrevented, `${undo.name} on ${place}`).toBe(true);
          expect([objects(), can("undo"), can("redo")], `${undo.name} on ${place}`).toEqual([1, "true", "true"]);
          expect((await press(target, redo.init)).defaultPrevented, `${redo.name} on ${place}`).toBe(true);
          expect([objects(), can("undo"), can("redo")], `${redo.name} on ${place}`).toEqual([0, "true", "false"]);
        }
      }
    }
  });

  /** A control outside the app's own markup, as a page's dropdown or slider is. Removed after the test. */
  const added: HTMLElement[] = [];
  afterEach(() => { for (const node of added.splice(0)) node.remove(); });
  function control(kind: string): HTMLElement {
    const node = kind === "select" ? document.createElement("select") : document.createElement("input");
    if (node instanceof HTMLInputElement) node.type = kind;
    document.body.append(node); added.push(node);
    return node;
  }
  /** Keys that reach the page body from a script, not from the browser: the copies the page passes on. */
  function bodyKeys(): { seen: KeyboardEvent[]; stop: () => void } {
    const seen: KeyboardEvent[] = [];
    const listener = (event: Event) => { if (event.target === document.body && event instanceof KeyboardEvent) seen.push(event); };
    document.body.addEventListener("keydown", listener);
    return { seen, stop: () => document.body.removeEventListener("keydown", listener) };
  }
  async function twoSteps(platform: Platform) {
    const source = molecules();
    await mount(platform, selectDocumentObjects(source, source.pages[0]!.id, [source.pages[0]!.objects.at(-1)!.id]));
    await press(document.body, { key: "Backspace", code: "Backspace" });
    await command("edit.selectAll");
    await press(document.body, { key: "Backspace", code: "Backspace" });
    expect(objects()).toBe(0);
  }
  const PLAIN = ["select", "checkbox", "radio", "range", "color"];

  it.each(PLATFORMS)("work from a dropdown, checkbox, radio button, slider and color well on %s, one step per press", async platform => {
    await twoSteps(platform);
    const keys = bodyKeys();
    try {
      for (const kind of PLAIN) {
        for (const undo of undoKeys(platform)) {
          for (const redo of redoKeys(platform)) {
            const target = control(kind);
            keys.seen.length = 0;
            expect((await press(target, undo.init)).defaultPrevented, `${undo.name} in ${kind}`).toBe(true);
            expect([objects(), can("undo"), can("redo")], `${undo.name} in ${kind}`).toEqual([1, "true", "true"]);
            // One copy of the key, with the same key, code, modifiers and repeat, from the page.
            expect(keys.seen, `${undo.name} in ${kind}`).toHaveLength(1);
            expect(keys.seen[0]).toMatchObject({ key: undo.init.key, code: undo.init.code, repeat: false,
              metaKey: !!undo.init.metaKey, ctrlKey: !!undo.init.ctrlKey, shiftKey: !!undo.init.shiftKey, altKey: false });
            keys.seen.length = 0;
            expect((await press(target, { ...redo.init, repeat: true })).defaultPrevented, `${redo.name} in ${kind}`).toBe(true);
            expect([objects(), can("undo"), can("redo")], `${redo.name} in ${kind}`).toEqual([0, "true", "false"]);
            expect(keys.seen).toHaveLength(1);
            expect(keys.seen[0]!.repeat).toBe(true);
          }
        }
      }
    } finally { keys.stop(); }
  });

  it.each(["text", "number", "date"])("leaves a %s field to its own undo", async kind => {
    await twoSteps("macos");
    const keys = bodyKeys();
    try {
      const target = control(kind);
      for (const { init } of [...MAC_UNDO, ...MAC_REDO]) expect((await press(target, init)).defaultPrevented).toBe(false);
      expect(keys.seen).toHaveLength(0);
      expect(objects()).toBe(0);
      expect(can("redo")).toBe("false");
    } finally { keys.stop(); }
  });

  it("leaves a textarea and editable content to their own undo", async () => {
    await twoSteps("macos");
    const keys = bodyKeys();
    try {
      const area = document.createElement("textarea");
      const editable = document.createElement("div");
      editable.setAttribute("contenteditable", "true");
      document.body.append(area, editable); added.push(area, editable);
      for (const target of [area, editable]) {
        expect((await press(target, MAC_UNDO[0]!.init)).defaultPrevented).toBe(false);
      }
      expect(keys.seen).toHaveLength(0);
      expect(objects()).toBe(0);
    } finally { keys.stop(); }
  });

  it.each(PLAIN)("does nothing from a %s while a modal dialog is open", async kind => {
    await twoSteps("macos");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog"); dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog); added.push(dialog);
    const target = control(kind);
    // The observer that tracks open dialogs reports in a microtask.
    await act(async () => { await Promise.resolve(); });
    expect((await press(target, MAC_UNDO[0]!.init)).defaultPrevented).toBe(true);
    expect([objects(), can("undo"), can("redo")]).toEqual([0, "true", "false"]);
    dialog.remove();
    await act(async () => { await Promise.resolve(); });
    await press(target, MAC_UNDO[0]!.init);
    expect(objects()).toBe(1);
  });

  it.each(PLAIN)("passes nothing on from a %s when a handler already canceled the key", async kind => {
    await twoSteps("macos");
    const keys = bodyKeys();
    const target = control(kind);
    const cancel = (event: Event) => event.preventDefault();
    target.addEventListener("keydown", cancel);
    try {
      expect((await press(target, MAC_UNDO[0]!.init)).defaultPrevented).toBe(true);
      expect(keys.seen).toHaveLength(0);
      expect([objects(), can("redo")]).toEqual([0, "false"]);
    } finally { keys.stop(); target.removeEventListener("keydown", cancel); }
  });

  it("passes a key on once, never in a loop, and undoes exactly one step", async () => {
    await twoSteps("macos");
    const target = control("select");
    let total = 0;
    const count = (event: Event) => { if (event instanceof KeyboardEvent && event.key === "z") total += 1; };
    window.addEventListener("keydown", count);
    try {
      await press(target, MAC_UNDO[0]!.init);
      // The original and one copy, nothing more.
      expect(total).toBe(2);
      expect(objects()).toBe(1);
    } finally { window.removeEventListener("keydown", count); }
  });

  it("are left to the browser outside the demo, as before", async () => {
    demo.on = false;
    await mount("macos", molecules());
    expect((await press(document.body, MAC_UNDO[0]!.init)).defaultPrevented).toBe(false);
  });

  describe("Ctrl+Z and Shift+Ctrl+Z on a Mac", () => {
    const CTRL_Z = { key: "z", code: "KeyZ", ctrlKey: true };
    const CTRL_SHIFT_Z = { key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true };

    it("undo and redo exactly once per press, from every place, and the original is canceled", async () => {
      await twoSteps("macos");
      const bodyCopies = bodyKeys();
      try {
        for (const [place, target] of places()) {
          const undo = await press(target, CTRL_Z);
          expect(undo.defaultPrevented, `Ctrl+Z on ${place}`).toBe(true);
          expect([objects(), can("undo"), can("redo")], `Ctrl+Z on ${place}`).toEqual([1, "true", "true"]);
          const redo = await press(target, CTRL_SHIFT_Z);
          expect(redo.defaultPrevented, `Shift+Ctrl+Z on ${place}`).toBe(true);
          expect([objects(), can("undo"), can("redo")], `Shift+Ctrl+Z on ${place}`).toEqual([0, "true", "false"]);
        }
        // The page body saw no copy of a key that came from the body or from a place under it, only its own bubbling.
        expect(bodyCopies.seen.every(key => !key.ctrlKey || key.target === document.body)).toBe(true);
      } finally { bodyCopies.stop(); }
    });

    it("hands the app one Cmd copy at the same target, and no Ctrl key", async () => {
      await twoSteps("macos");
      const seen: KeyboardEvent[] = [];
      const listen = (event: Event) => { if (event instanceof KeyboardEvent && event.key.toLowerCase() === "z") seen.push(event); };
      const target = canvas();
      window.addEventListener("keydown", listen);
      try {
        await press(target, CTRL_Z);
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: "z" });
        expect(objects()).toBe(1);
      } finally { window.removeEventListener("keydown", listen); }
    });

    it("works from a dropdown through the body copy, one step per press", async () => {
      await twoSteps("macos");
      await press(control("select"), CTRL_Z);
      expect(objects()).toBe(1);
      await press(control("checkbox"), CTRL_SHIFT_Z);
      expect(objects()).toBe(0);
    });

    it.each(["text", "number"])("changes nothing in a %s field", async kind => {
      await twoSteps("macos");
      const field = control(kind);
      for (const init of [CTRL_Z, CTRL_SHIFT_Z]) expect((await press(field, init)).defaultPrevented).toBe(false);
      expect(objects()).toBe(0);
      const area = document.createElement("textarea");
      document.body.append(area); added.push(area);
      expect((await press(area, CTRL_Z)).defaultPrevented).toBe(false);
    });

    it("ignores Ctrl+Option+Z, Ctrl+Cmd+Z and other letters", async () => {
      await twoSteps("macos");
      for (const init of [{ ...CTRL_Z, altKey: true }, { ...CTRL_Z, metaKey: true }, { key: "y", code: "KeyY", ctrlKey: true }]) {
        const event = await press(document.body, init);
        expect(objects(), JSON.stringify(init)).toBe(0);
        expect(event.defaultPrevented, JSON.stringify(init)).toBe(false);
      }
    });

    it.each(["windows", "linux"] as const)("changes nothing on %s", async platform => {
      await twoSteps(platform);
      const bodyCopies = bodyKeys();
      try {
        // Ctrl+Z is the app's own key there, and it is not turned into any other.
        await press(document.body, CTRL_Z);
        expect(objects()).toBe(1);
        expect(bodyCopies.seen).toHaveLength(1);
        expect(isMacControlUndoKey(new KeyboardEvent("keydown", CTRL_Z), platform)).toBe(false);
      } finally { bodyCopies.stop(); }
    });

    it("is left to the browser outside the demo", async () => {
      demo.on = false;
      await mount("macos", molecules());
      expect((await press(document.body, CTRL_Z)).defaultPrevented).toBe(false);
    });
  });

  describe("the Undo and Redo buttons in the demo bar", () => {
    let bar: HTMLDivElement, barRoot: Root;
    beforeEach(() => { bar = document.createElement("div"); document.body.append(bar); barRoot = createRoot(bar); });
    afterEach(async () => { await act(async () => barRoot.unmount()); bar.remove(); });
    const barButton = (name: string) => bar.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
    const unavailable = (name: string) => barButton(name).getAttribute("aria-disabled") === "true";
    const click = async (name: string) => { await act(async () => barButton(name).click()); await act(async () => { await vi.dynamicImportSettled(); }); };

    it("undo and redo the drawing one step per click, and the focus stays in the drawing", async () => {
      await twoSteps("macos");
      await act(async () => barRoot.render(<DemoBar version="1.2.6" />));
      expect([unavailable("Undo"), unavailable("Redo")]).toEqual([false, true]);
      const page = canvas();
      page.tabIndex = 0;
      page.focus();
      await click("Undo");
      expect([objects(), unavailable("Redo")]).toEqual([1, false]);
      await click("Undo");
      expect([objects(), unavailable("Undo")]).toEqual([2, true]);
      await click("Redo");
      expect(objects()).toBe(1);
      expect(document.activeElement).toBe(page);
    });

    it("are unavailable with nothing to undo, and then do nothing", async () => {
      await mount("macos", molecules());
      await act(async () => barRoot.render(<DemoBar version="1.2.6" />));
      expect([unavailable("Undo"), unavailable("Redo")]).toEqual([true, true]);
      await click("Undo");
      expect(objects()).toBe(2);
    });

    it("keep the focus in a text field when pressed", async () => {
      await twoSteps("macos");
      await act(async () => barRoot.render(<DemoBar version="1.2.6" />));
      const field = document.createElement("input");
      document.body.append(field); added.push(field);
      field.focus();
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      await act(async () => { barButton("Undo").dispatchEvent(down); });
      expect(down.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(field);
    });

    it("are not in the normal build's page", async () => {
      demo.on = false;
      await mount("macos", molecules());
      expect(document.querySelector('button[aria-label="Undo"]')).toBeNull();
    });
  });
});
