// @vitest-environment jsdom
// Owner report: double-click a resize handle of a selected object, type 150, Enter: the stretch box
// opened with the caret behind "100" and nothing selected, so 150 became 100150 and Enter stretched the
// drawing about 1000 times. The box now opens with its X number selected, as the rotate box does.
// Typing here is what a person does: each key replaces the field's current selection (selectionStart to
// selectionEnd); setting the whole value at once would not catch that.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { depictSmiles2D } from "@chemdraft/ocl-adapter";
import { resetRdkitForTesting, setRdkitModuleLoader } from "@chemdraft/rdkit-adapter";
import { createSmilesMolecule } from "@chemdraft/document-workflow-core";
import { MainWindow } from "./MainWindow";
import { createPhase4Document } from "./documentWorkflow";
import { DOM_COMMAND_EVENT } from "./window-manager";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("typing a stretch into the box opened from a resize handle", () => {
  let container: HTMLDivElement;
  let root: Root;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

  beforeAll(() => {
    const vendor = resolve("packages/rdkit-adapter/vendor");
    const glue = resolve(vendor, "RDKit_minimal.js");
    const wasmBinary = new Uint8Array(readFileSync(resolve(vendor, "RDKit_minimal.wasm")));
    const factory = new Function("require", "__dirname", `${readFileSync(glue, "utf8")}\n;return initRDKitModule;`)(createRequire(glue), vendor);
    setRdkitModuleLoader(() => factory({ wasmBinary }));
  });
  afterAll(resetRdkitForTesting);
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    delete window.__CHEMDRAFT_AGENT__;
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const objects = () => structuredClone(snapshot().document.pages[0].objects);
  const molecule = () => objects()[0] as MoleculeObject;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const stretchForm = () => container.querySelector<HTMLFormElement>("[data-scale-input-popover]");
  const field = (label: string) => container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const command = (commandId: string) => act(async () => {
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } }));
  });
  const selection = (input: HTMLInputElement) => [input.selectionStart, input.selectionEnd];

  /** Selected molecule on the page, then a double-click on its resize handle, which was focused by the press. */
  async function openStretchBox() {
    const doc: ChemDraftDocument = createPhase4Document("Stretch typing");
    const source = createSmilesMolecule(doc, { x: 200, y: 200 }, depictSmiles2D("CCO"), "CCO") as MoleculeObject;
    doc.pages[0].objects = [source];
    doc.selection.objectIds = [source.id];
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument: doc, initialActiveToolCommandId: "tool.select", initialPaletteMode: "hidden",
      initialRulersVisible: false, initialCrosshairsVisible: false, nativePalette: false
    })));
    const { width, height } = doc.pages[0];
    const rect = { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
    const corner = container.querySelector<HTMLElement>("[data-object-resize-corner]")!;
    expect(corner).not.toBeNull();
    await act(async () => {
      corner.focus();
      corner.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));
    });
    expect(stretchForm()).not.toBeNull();
  }
  /** One key into whatever has focus: replaces its current selection, then the caret sits after it. */
  async function typeKey(character: string) {
    const target = document.activeElement as HTMLInputElement;
    await act(async () => {
      const down = new KeyboardEvent("keydown", { key: character, bubbles: true, cancelable: true });
      target.dispatchEvent(down);
      if (!down.defaultPrevented && target instanceof HTMLInputElement) {
        const start = target.selectionStart ?? target.value.length;
        const end = target.selectionEnd ?? start;
        setValue.call(target, target.value.slice(0, start) + character + target.value.slice(end));
        target.setSelectionRange(start + 1, start + 1);
        target.dispatchEvent(new Event("input", { bubbles: true }));
      }
      target.dispatchEvent(new KeyboardEvent("keyup", { key: character, bubbles: true, cancelable: true }));
    });
  }
  const typeKeys = async (text: string) => { for (const character of text) await typeKey(character); };
  /** What Tab does in a browser: focus moves in and the field's whole text is selected. */
  const tabTo = (target: HTMLInputElement) => act(async () => { target.focus(); target.select(); });
  const press = (target: Element, key: string) => act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

  it("opens with the focus in X and its 100 selected, so typing replaces it", async () => {
    await openStretchBox();
    const x = field("X stretch percent");
    expect(document.activeElement).toBe(x);
    expect(x.value).toBe("100");
    expect(selection(x)).toEqual([0, 3]);
    await typeKeys("150");
    expect(x.value).toBe("150");
    expect(field("Y stretch percent").value).toBe("100");
  });

  it("typing 150 into X and Y, then Enter, stretches to 150 percent with one undo step", async () => {
    await openStretchBox();
    const start = objects();
    await typeKeys("150");
    await tabTo(field("Y stretch percent"));
    expect(selection(field("Y stretch percent"))).toEqual([0, 3]);
    await typeKeys("150");
    expect(field("X stretch percent").value).toBe("150");
    expect(field("Y stretch percent").value).toBe("150");
    await press(field("Y stretch percent"), "Enter");
    expect(stretchForm()).toBeNull();
    expect(status()).toBe("Stretch applied");
    expect(molecule().transform).toMatchObject({ scaleX: 1.5, scaleY: 1.5 });
    await command("edit.undo");
    expect(objects()).toEqual(start);
    await command("edit.undo");
    expect(status()).toBe("Nothing to undo");
    expect(objects()).toEqual(start);
  });

  it("Enter right after typing 150 in X stretches by 150 percent across, never a thousandfold", async () => {
    await openStretchBox();
    await typeKeys("150");
    await press(field("X stretch percent"), "Enter");
    expect(stretchForm()).toBeNull();
    expect(molecule().transform).toMatchObject({ scaleX: 1.5, scaleY: 1 });
  });

  it("after the first typed digit the selection is not taken again, not even by the reclaim timers", async () => {
    await openStretchBox();
    const x = field("X stretch percent");
    await typeKey("1");
    expect(selection(x)).toEqual([1, 1]);
    await act(async () => { await new Promise<void>((done) => setTimeout(done, 300)); });
    expect(document.activeElement).toBe(x);
    expect(selection(x)).toEqual([1, 1]);
    await typeKeys("50");
    expect(x.value).toBe("150");
  });
});
