// @vitest-environment jsdom
// Ledger settings-field-keeps-keyboard-after-return (v1.2.3 and later): Return in a Drawn Structure
// Settings field applies the value, and the field must then give the keyboard back to the document
// canvas so a one-key tool shortcut (X = Single Bond, T = Text) works at once. The agent bridge's
// synthetic events skip default focus moves (AGENTS.md section 5), so this uses real focus calls.
// Named for the 1.3 focus work: settings-field-return-focus.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatches } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import { createNativeSingleBondMolecule, createPhase4Document, selectDocumentObjects } from "./documentWorkflow";
import { bondDrawingToolCommandId } from "./bondToolCommands";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { DOM_COMMAND_EVENT } from "./window-manager";
import { toggleDrawnStructureSettingsCommandId } from "./commands";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

let container: HTMLDivElement;
let root: Root;

describe.each(["macos", "windows"] as const)("settings-field-return-focus on %s", platform => {
  beforeEach(async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    HTMLElement.prototype.setPointerCapture ??= () => {};
    HTMLElement.prototype.releasePointerCapture ??= () => {};
    HTMLElement.prototype.hasPointerCapture ??= () => false;
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    let drawing = createPhase4Document("Settings focus");
    const molecule = createNativeSingleBondMolecule(drawing, { x: 100, y: 100 });
    drawing = applyPatches(drawing, [{ op: "addObject", pageId: drawing.pages[0].id, object: molecule }]);
    drawing = selectDocumentObjects(drawing, drawing.pages[0].id, [molecule.id]);
    await act(async () => root.render(<MainWindow initialDocument={drawing} initialActiveToolCommandId="tool.select"
      initialPaletteMode="hidden" initialRulersVisible={false} nativePalette={false} shortcutPlatform={platform} />));
    await act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT,
      { detail: { commandId: toggleDrawnStructureSettingsCommandId } })));
  });
  afterEach(async () => {
    await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  async function keydown(target: Element, key: string) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => target.dispatchEvent(event));
    return event;
  }

  it("hands the keyboard to the canvas after Return in Target bond length, so X selects Single Bond", async () => {
    const canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Target bond length"]')!;
    expect(input).not.toBeNull();
    expect(input.disabled).toBe(false);
    await act(async () => input.focus());
    expect(document.activeElement).toBe(input);

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "30");
      input.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
    });
    // Typing still works normally before Return: the field keeps the keyboard.
    expect(document.activeElement).toBe(input);
    const enter = await keydown(input, "Enter");
    expect(enter.defaultPrevented).toBe(true);

    expect(document.activeElement).toBe(canvas);
    const main = container.querySelector<HTMLElement>("main.app-shell")!;
    expect(main.dataset.activeTool).toBe("tool.select");
    const x = await keydown(document.activeElement ?? document.body, "x");
    expect(x.defaultPrevented).toBe(true);
    expect(main.dataset.activeTool).toBe(bondDrawingToolCommandId("single"));
  });

  it.each(["Escape", "Tab"])("leaves %s in Target bond length as it was: the field keeps the keyboard", async key => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Target bond length"]')!;
    await act(async () => input.focus());
    await keydown(input, key);
    expect(document.activeElement).toBe(input);
  });
});
