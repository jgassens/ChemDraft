// @vitest-environment jsdom

// Tester report: no working Undo. Edit ▸ Undo/Redo were AppKit's predefined items, which send
// undo: to the webview's text undo manager and never reach the drawing's history. They are now
// routed menu commands (edit.undo / edit.redo) delivered as the `chemdraft:native-command` DOM
// event, exactly as Rust's `emit_command_to_main` dispatches every routed menu click.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import { createPhase4Document, insertNativeTemplateMolecule, selectDocumentObjects } from "./documentWorkflow";
import {
  cleanPromptHistoryKey,
  editHistoryDirection,
  forceDocumentHistoryCommandId,
  installSecondaryWindowEditHistory,
  isCleanPromptComposer,
  isForcedDocumentHistoryCommandId,
  isTextEditingElement,
  resolveEditHistoryRoute,
  stripForcedDocumentHistorySuffix,
  textHistoryChordDirection
} from "./editHistoryRouting";
import { DOM_COMMAND_EVENT } from "./window-manager";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pageRect = {
  x: 0,
  y: 0,
  left: 0,
  top: 0,
  right: 792,
  bottom: 612,
  width: 792,
  height: 612,
  toJSON: () => ({})
} as DOMRect;

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe("edit history routing", () => {
  it("maps only the two history commands", () => {
    expect(editHistoryDirection("edit.undo")).toBe("undo");
    expect(editHistoryDirection("edit.redo")).toBe("redo");
    expect(editHistoryDirection("clipboard.copy")).toBeUndefined();
  });

  it("sends a focused text field's undo to the field, whatever the document history holds", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    for (const element of [input, textarea, editable]) {
      expect(isTextEditingElement(element)).toBe(true);
      expect(resolveEditHistoryRoute("undo", { activeElement: element, canUndo: true, canRedo: true })).toBe("text");
      expect(resolveEditHistoryRoute("redo", { activeElement: element, canUndo: false, canRedo: false })).toBe("text");
    }
  });

  it("treats only real text entry as a text field", () => {
    const textLike = ["", "text", "search", "number", "email", "url", "tel", "password", "TEXT"].map((type) => {
      const input = document.createElement("input");
      if (type) {
        input.setAttribute("type", type);
      }
      return input;
    });
    const editableChild = document.createElement("span");
    const editableHost = document.createElement("div");
    editableHost.setAttribute("contenteditable", "");
    editableHost.append(editableChild);
    for (const element of [...textLike, document.createElement("textarea"), editableHost, editableChild]) {
      expect(isTextEditingElement(element), element.outerHTML).toBe(true);
    }

    // No text to undo: ⌘Z on these must reach the drawing, not vanish into execCommand.
    const nonText = ["checkbox", "radio", "range", "color", "button", "submit", "file"].map((type) => {
      const input = document.createElement("input");
      input.setAttribute("type", type);
      return input;
    });
    const notEditable = document.createElement("div");
    notEditable.setAttribute("contenteditable", "false");
    for (const element of [...nonText, document.createElement("select"), document.createElement("button"), notEditable, document.body]) {
      expect(isTextEditingElement(element), element.outerHTML.slice(0, 60)).toBe(false);
      expect(resolveEditHistoryRoute("undo", { activeElement: element, canUndo: true, canRedo: false })).toBe("document");
    }
    expect(isTextEditingElement(null)).toBe(false);
  });

  it("routes clean palette number history to the document while keeping draft and ordinary numbers native", () => {
    const field = document.createElement("input");
    field.type = "number";
    for (const draft of [undefined, "true", "false"]) {
      if (draft === undefined) delete field.dataset.paletteNumberDraft;
      else field.dataset.paletteNumberDraft = draft;
      // It remains an editor for Select All and all other text operations.
      expect(isTextEditingElement(field)).toBe(true);
      for (const direction of ["undo", "redo"] as const) {
        expect(resolveEditHistoryRoute(direction, { activeElement: field, canUndo: true, canRedo: true }))
          .toBe(draft === "false" ? "document" : "text");
        expect(resolveEditHistoryRoute(direction, { activeElement: field, canUndo: false, canRedo: false }))
          .toBe(draft === "false" ? "nothing" : "text");
      }
    }
  });

  it("routes an empty, unedited prompt box's history to the document, and an edited or filled one to its text", () => {
    const prompt = document.createElement("textarea");
    for (const [clean, value, expected] of [
      [undefined, "", "text"], ["false", "", "text"], ["true", "", "document"], ["true", "draft", "text"]
    ] as const) {
      if (clean === undefined) delete prompt.dataset.promptClean;
      else prompt.dataset.promptClean = clean;
      prompt.value = value;
      expect(isCleanPromptComposer(prompt)).toBe(expected === "document");
      expect(resolveEditHistoryRoute("undo", { activeElement: prompt, canUndo: true, canRedo: true })).toBe(expected);
      expect(resolveEditHistoryRoute("redo", { activeElement: prompt, canUndo: false, canRedo: false }))
        .toBe(expected === "document" ? "nothing" : "text");
    }
    // Only a prompt textarea carries the mark.
    const input = document.createElement("input");
    input.dataset.promptClean = "true";
    expect(isCleanPromptComposer(input)).toBe(false);
  });

  it("reads each platform's text-history chords and leaves IME keys alone", () => {
    const chord = (init: Partial<KeyboardEvent>) => ({ key: "z", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });
    expect(textHistoryChordDirection(chord({ metaKey: true }), "macos")).toBe("undo");
    expect(textHistoryChordDirection(chord({ metaKey: true, shiftKey: true, key: "Z" }), "macos")).toBe("redo");
    expect(textHistoryChordDirection(chord({ ctrlKey: true }), "macos")).toBeUndefined();
    expect(textHistoryChordDirection(chord({ metaKey: true, key: "y" }), "macos")).toBeUndefined();
    for (const platform of ["windows", "linux"] as const) {
      expect(textHistoryChordDirection(chord({ ctrlKey: true }), platform)).toBe("undo");
      expect(textHistoryChordDirection(chord({ ctrlKey: true, shiftKey: true, key: "Z" }), platform)).toBe("redo");
      expect(textHistoryChordDirection(chord({ ctrlKey: true, key: "y" }), platform)).toBe("redo");
      expect(textHistoryChordDirection(chord({ metaKey: true }), platform)).toBeUndefined();
      expect(textHistoryChordDirection(chord({ ctrlKey: true, altKey: true }), platform)).toBeUndefined();
    }
    const prompt = document.createElement("textarea");
    prompt.dataset.promptClean = "true";
    document.body.append(prompt);
    const key = (init: KeyboardEventInit, keyCode?: number) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
      let direction: ReturnType<typeof cleanPromptHistoryKey>;
      const listener = (seen: KeyboardEvent) => { direction = cleanPromptHistoryKey(seen, "windows"); };
      window.addEventListener("keydown", listener);
      prompt.dispatchEvent(event);
      window.removeEventListener("keydown", listener);
      return direction;
    };
    expect(key({ key: "z", ctrlKey: true })).toBe("undo");
    expect(key({ key: "z", ctrlKey: true, isComposing: true })).toBeUndefined();
    expect(key({ key: "Process", ctrlKey: true })).toBeUndefined();
    expect(key({ key: "z", ctrlKey: true }, 229)).toBeUndefined();
    prompt.dataset.promptClean = "false";
    expect(key({ key: "z", ctrlKey: true })).toBeUndefined();
    prompt.remove();
  });

  it("sends canvas undo to the document, or reports nothing to undo", () => {
    const button = document.createElement("button");
    expect(resolveEditHistoryRoute("undo", { activeElement: document.body, canUndo: true, canRedo: false })).toBe("document");
    expect(resolveEditHistoryRoute("undo", { activeElement: button, canUndo: true, canRedo: false })).toBe("document");
    expect(resolveEditHistoryRoute("redo", { activeElement: null, canUndo: true, canRedo: false })).toBe("nothing");
  });

  it("skips the text-field check when the caller forces the document route", () => {
    const field = document.createElement("input");
    // Ordinarily a focused text field wins...
    expect(resolveEditHistoryRoute("undo", { activeElement: field, canUndo: true, canRedo: false })).toBe("text");
    // ...but a secondary window has already established no text field is focused THERE, so the
    // document window must not re-decide that from its own (possibly stale) active element.
    expect(
      resolveEditHistoryRoute("undo", { activeElement: field, canUndo: true, canRedo: false }, { forceDocument: true })
    ).toBe("document");
    expect(
      resolveEditHistoryRoute("redo", { activeElement: field, canUndo: false, canRedo: false }, { forceDocument: true })
    ).toBe("nothing");
  });

  it("round-trips the forced-document commandId wrapper", () => {
    const wrapped = forceDocumentHistoryCommandId("edit.undo");
    expect(wrapped).not.toBe("edit.undo");
    expect(isForcedDocumentHistoryCommandId(wrapped)).toBe(true);
    expect(isForcedDocumentHistoryCommandId("edit.undo")).toBe(false);
    expect(stripForcedDocumentHistorySuffix(wrapped)).toBe("edit.undo");
    expect(stripForcedDocumentHistorySuffix("edit.undo")).toBe("edit.undo");
    expect(editHistoryDirection(stripForcedDocumentHistorySuffix(wrapped))).toBe("undo");
  });
});

// Rust delivers Edit ▸ Undo / Redo to the key window. In a palette, popover, preferences, or plugin
// panel window, a focused text field undoes its own text; otherwise the drawing is undone.
describe("Edit ▸ Undo / Redo in a secondary window", () => {
  let uninstall: (() => void) | undefined;

  afterEach(() => {
    uninstall?.();
    uninstall = undefined;
    document.body.replaceChildren();
    Reflect.deleteProperty(document, "execCommand");
  });

  function install() {
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    const forwardToMain = vi.fn(async (_commandId: string) => undefined);
    uninstall = installSecondaryWindowEditHistory({ forwardToMain });
    return { execCommand, forwardToMain };
  }

  function chooseMenuItem(commandId: string) {
    window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } }));
  }

  it("undoes the focused text field's text and leaves the drawing alone", () => {
    const { execCommand, forwardToMain } = install();
    const search = document.createElement("input");
    search.setAttribute("type", "search");
    document.body.append(search);
    search.focus();

    chooseMenuItem("edit.undo");
    chooseMenuItem("edit.redo");
    expect(execCommand.mock.calls).toEqual([["undo"], ["redo"]]);
    expect(forwardToMain).not.toHaveBeenCalled();
  });

  it("forwards to the document window when no text field is focused", () => {
    const { execCommand, forwardToMain } = install();
    const checkbox = document.createElement("input");
    checkbox.setAttribute("type", "checkbox");
    document.body.append(checkbox);
    checkbox.focus();

    chooseMenuItem("edit.undo");
    checkbox.blur();
    chooseMenuItem("edit.redo");
    // Wrapped so the document window skips its own (possibly stale) text-field check: see
    // `forceDocumentHistoryCommandId`.
    expect(forwardToMain.mock.calls).toEqual([
      [forceDocumentHistoryCommandId("edit.undo")],
      [forceDocumentHistoryCommandId("edit.redo")]
    ]);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("Select All selects the focused secondary field and forwards only without a focused editor", () => {
    const { forwardToMain } = install();
    const field = document.createElement("input"); field.type = "number";
    document.body.append(field); field.focus();
    const select = vi.spyOn(field, "select");
    chooseMenuItem("edit.selectAll");
    expect(select).toHaveBeenCalledOnce(); expect(forwardToMain).not.toHaveBeenCalled();
    field.blur(); chooseMenuItem("edit.selectAll");
    expect(forwardToMain).toHaveBeenCalledExactlyOnceWith(forceDocumentHistoryCommandId("edit.selectAll"));
  });

  it("forwards a clean prompt box's menu Undo and Redo, and its keys once each on every platform", () => {
    for (const platform of ["macos", "windows", "linux"] as const) {
      const execCommand = vi.fn(() => true);
      Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
      const forwardToMain = vi.fn(async (_commandId: string) => undefined);
      uninstall = installSecondaryWindowEditHistory({ forwardToMain, platform });
      const prompt = document.createElement("textarea");
      prompt.dataset.promptClean = "true";
      document.body.append(prompt);
      prompt.focus();
      chooseMenuItem("edit.undo");
      const mod = platform === "macos" ? { metaKey: true } : { ctrlKey: true };
      const keys = [{ key: "z", ...mod }, { key: "Z", shiftKey: true, ...mod }, ...(platform === "macos" ? [] : [{ key: "y", ...mod }])];
      const events = keys.map(init => new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
      events.forEach(event => prompt.dispatchEvent(event));
      expect(events.map(event => event.defaultPrevented)).toEqual(events.map(() => true));
      expect(forwardToMain.mock.calls).toEqual([["edit.undo"], ...keys.map(init => [init.key === "z" ? "edit.undo" : "edit.redo"])]
        .map(([id]) => [forceDocumentHistoryCommandId(id!)]));
      // Once the user edits it, the box keeps its own history.
      prompt.dataset.promptClean = "false";
      const typed = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "z", ...mod });
      prompt.dispatchEvent(typed);
      chooseMenuItem("edit.undo");
      expect(typed.defaultPrevented).toBe(false);
      expect(execCommand.mock.calls).toEqual([["undo"]]);
      expect(forwardToMain).toHaveBeenCalledTimes(1 + keys.length);
      uninstall();
      uninstall = undefined;
      prompt.remove();
    }
  });

  it("ignores every other command, and stops listening once uninstalled", () => {
    const { execCommand, forwardToMain } = install();
    chooseMenuItem("layout.group");
    uninstall?.();
    uninstall = undefined;
    chooseMenuItem("edit.undo");
    expect(forwardToMain).not.toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
  });
});

describe("Edit menu Undo / Redo", () => {
  let container: HTMLDivElement;
  let root: Root;
  let originalResizeObserver: typeof ResizeObserver | undefined;

  beforeEach(() => {
    originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;
    HTMLElement.prototype.setPointerCapture = () => {};
    HTMLElement.prototype.releasePointerCapture = () => {};
    HTMLElement.prototype.hasPointerCapture = () => false;
    window.history.replaceState(null, "", "/?agentBridge=1");

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, "execCommand");
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
    } else {
      Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  });

  /** Two rings, the first selected, so two separate deletions make two undo steps. */
  function twoRingDocument(): ChemDraftDocument {
    const oneRing = insertNativeTemplateMolecule(createPhase4Document("Edit menu undo"), { x: 200, y: 300 }, "cyclohexane");
    const twoRings = insertNativeTemplateMolecule(oneRing, { x: 500, y: 300 }, "cyclohexane");
    const firstRingId = twoRings.pages[0].objects[0]!.id;
    return selectDocumentObjects(twoRings, twoRings.pages[0].id, [firstRingId]);
  }

  async function renderMainWindow(initialDocument: ChemDraftDocument, shortcutPlatform?: "macos" | "windows" | "linux") {
    await act(async () => {
      root.render(createElement(MainWindow, {
        shortcutPlatform,
        initialActiveToolCommandId: "tool.select",
        initialCrosshairsVisible: false,
        initialDocument,
        initialPaletteMode: "hidden",
        initialRulersVisible: false,
        nativePalette: true
      }));
    });
    const page = container.querySelector<HTMLElement>(".page");
    if (!page) {
      throw new Error("Expected rendered page.");
    }
    page.getBoundingClientRect = () => pageRect;
    await settle();
  }

  async function settle() {
    await act(async () => {
      await Promise.resolve();
    });
  }

  function objectCount(): number {
    const agent = window.__CHEMDRAFT_AGENT__;
    if (!agent) {
      throw new Error("Expected agent bridge.");
    }
    return agent.snapshot().document.pages[0].objects.length;
  }

  function statusText(): string {
    return container.querySelector(".status-bar")?.textContent ?? container.textContent ?? "";
  }

  async function press(init: KeyboardEventInit, target: EventTarget = window): Promise<KeyboardEvent> {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    await act(async () => {
      target.dispatchEvent(event);
    });
    await settle();
    return event;
  }

  /** What Rust's `emit_command_to_main` evaluates in the webview for a routed menu click. */
  async function chooseMenuItem(commandId: string) {
    await act(async () => {
      window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } }));
    });
    await settle();
  }

  /** Delete the selected ring, then select-all and delete the other: two undo steps, zero objects. */
  async function deleteBothRingsSeparately() {
    await press({ key: "Delete" });
    expect(objectCount()).toBe(1);
    await chooseMenuItem("edit.selectAll");
    await press({ key: "Delete" });
    expect(objectCount()).toBe(0);
  }

  it("Edit ▸ Undo and Edit ▸ Redo undo and redo the drawing", async () => {
    await renderMainWindow(twoRingDocument());
    await deleteBothRingsSeparately();

    await chooseMenuItem("edit.undo");
    expect(objectCount()).toBe(1);
    await chooseMenuItem("edit.undo");
    expect(objectCount()).toBe(2);
    await chooseMenuItem("edit.redo");
    expect(objectCount()).toBe(1);
  });

  it("choosing Undo with nothing to undo is harmless and says so", async () => {
    await renderMainWindow(twoRingDocument());
    await chooseMenuItem("edit.undo");
    expect(objectCount()).toBe(2);
    expect(statusText()).toContain("Nothing to undo");
    expect(statusText()).not.toContain("disabled");
  });

  it("one ⌘Z press undoes exactly one step, and claims the key so the menu does not fire again", async () => {
    await renderMainWindow(twoRingDocument());
    await deleteBothRingsSeparately();

    // WebKit skips the menu's key equivalent when the page cancels the keydown; that is what keeps
    // the ⌘Z accelerator on Edit ▸ Undo from undoing a second time.
    const undo = await press({ key: "z", metaKey: true });
    expect(undo.defaultPrevented).toBe(true);
    expect(objectCount()).toBe(1);

    const redo = await press({ key: "z", metaKey: true, shiftKey: true });
    expect(redo.defaultPrevented).toBe(true);
    expect(objectCount()).toBe(0);
  });

  it("with a text field focused, ⌘Z and Edit ▸ Undo do native text undo and leave the drawing alone", async () => {
    await renderMainWindow(twoRingDocument());
    await deleteBothRingsSeparately();

    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    const field = document.createElement("input");
    container.append(field);
    field.focus();
    expect(document.activeElement).toBe(field);

    // The keydown is left to the system, so the native menu's ⌘Z equivalent delivers it once…
    const keydown = await press({ key: "z", metaKey: true }, field);
    expect(keydown.defaultPrevented).toBe(false);
    expect(objectCount()).toBe(0);

    // …as this routed menu command, which goes to the field's own undo stack.
    await chooseMenuItem("edit.undo");
    await chooseMenuItem("edit.redo");
    expect(execCommand.mock.calls).toEqual([["undo"], ["redo"]]);
    expect(objectCount()).toBe(0);

    field.blur();
    await chooseMenuItem("edit.undo");
    expect(objectCount()).toBe(1);
    expect(execCommand).toHaveBeenCalledTimes(2);
  });

  it("a command forwarded from a secondary window undoes the drawing even with a stale focused field of its own", async () => {
    await renderMainWindow(twoRingDocument());
    await deleteBothRingsSeparately();

    // A hidden field left over in the document window: it never blurred because this window was not
    // key while a palette window had focus, so `document.activeElement` here still points at it.
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    const staleField = document.createElement("input");
    container.append(staleField);
    staleField.focus();
    expect(document.activeElement).toBe(staleField);

    // The secondary window already established that no text field was focused THERE, and forwards
    // with the forcing wrapper; this window must not re-decide from its own (stale) active element.
    await chooseMenuItem(forceDocumentHistoryCommandId("edit.undo"));
    expect(objectCount()).toBe(1);
    expect(execCommand).not.toHaveBeenCalled();

    await chooseMenuItem(forceDocumentHistoryCommandId("edit.redo"));
    expect(objectCount()).toBe(0);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("an unforced command still reports 'Nothing to undo' rather than silently going to a stale field", async () => {
    await renderMainWindow(twoRingDocument());

    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    const staleField = document.createElement("input");
    container.append(staleField);
    staleField.focus();

    await chooseMenuItem(forceDocumentHistoryCommandId("edit.undo"));
    expect(objectCount()).toBe(2);
    expect(statusText()).toContain("Nothing to undo");
    expect(execCommand).not.toHaveBeenCalled();
  });

  describe.each(["macos", "windows", "linux"] as const)("from an empty, unedited plugin prompt box (%s)", platform => {
    const mod = platform === "macos" ? { metaKey: true } : { ctrlKey: true };
    const redoKeys: KeyboardEventInit[] = platform === "macos"
      ? [{ key: "z", shiftKey: true, ...mod }] : [{ key: "z", shiftKey: true, ...mod }, { key: "y", ...mod }];

    async function promptBox(clean: boolean) {
      const execCommand = vi.fn(() => true);
      Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
      const prompt = document.createElement("textarea");
      prompt.dataset.promptClean = String(clean);
      container.append(prompt);
      prompt.focus();
      return { prompt, execCommand };
    }

    it("Edit > Undo and Redo step the drawing and say so, until the user edits the box", async () => {
      await renderMainWindow(twoRingDocument(), platform);
      await deleteBothRingsSeparately();
      const { prompt, execCommand } = await promptBox(true);
      await chooseMenuItem("edit.undo");
      expect(objectCount()).toBe(1);
      expect(statusText()).toContain("Undid");
      await chooseMenuItem("edit.redo");
      expect(objectCount()).toBe(0);
      expect(document.activeElement).toBe(prompt);
      expect(execCommand).not.toHaveBeenCalled();
      // Once the user edits the box (`usePromptComposer` marks it), Undo is the box's own and the page is untouched.
      prompt.dataset.promptClean = "false";
      const key = await press({ key: "z", ...mod }, prompt);
      expect(key.defaultPrevented).toBe(false);
      await chooseMenuItem("edit.undo");
      expect(execCommand.mock.calls).toEqual([["undo"]]);
      expect(objectCount()).toBe(0);
    });

    it("each Undo and Redo key steps the drawing exactly once, claims the key, and leaves the caret in the box", async () => {
      await renderMainWindow(twoRingDocument(), platform);
      await deleteBothRingsSeparately();
      const { prompt, execCommand } = await promptBox(true);
      const undo = await press({ key: "z", ...mod }, prompt);
      // Cancelled: the box's own text undo and the macOS menu key equivalent do not run as well.
      expect(undo.defaultPrevented).toBe(true);
      expect(objectCount()).toBe(1);
      expect(statusText()).toContain("Undid");
      await press({ key: "z", ...mod }, prompt);
      expect(objectCount()).toBe(2);
      for (const [index, init] of redoKeys.entries()) {
        const redo = await press(init, prompt);
        expect(redo.defaultPrevented).toBe(true);
        expect(objectCount()).toBe(1 - index);
      }
      expect(document.activeElement).toBe(prompt);
      expect(execCommand).not.toHaveBeenCalled();
    });

    it("says Nothing to undo when the drawing has nothing to undo", async () => {
      await renderMainWindow(twoRingDocument(), platform);
      const { prompt } = await promptBox(true);
      await press({ key: "z", ...mod }, prompt);
      expect(objectCount()).toBe(2);
      expect(statusText()).toContain("Nothing to undo");
    });

  });
});
