// @vitest-environment jsdom
// empty-text-box: a text box whose edit ends without text removes itself.
//   1. A new box (a click, or a drag-out, with the Text tool) is NOT in the document or its history until something is
//      typed or pasted in it: the canvas, its editor and the Text toolbar show it beside the document. It goes with its
//      editor however its edit ends (a click elsewhere, Escape, another tool, editing another box, a tab switch), also
//      when the user only clicked in the placeholder, moved the caret, styled, coloured or dragged it out, or took it back
//      to its placeholder with the editor's own Undo. Typing or pasting the word "Text" keeps it (decision 7).
//   2. A box whose text is empty when its edit ends is removed. White space is text: a box of spaces stays (decision 1).
//      A new box typed in and emptied leaves no trace; a box the history holds (an older box, or a new one whose edit an
//      intervening change recorded) goes as ONE Undo entry that brings it back as the edit found it (decision 5).
//   3. Nothing the box does rewrites an Undo entry: other changes made while it was open keep their steps, and Redo
//      there before it stays. Undo with an untouched box open only takes the box away (decision 6).
//   4. Only the box whose edit just ended is touched: other empty text objects stay, and a reaction's conditions text,
//      attached to its arrow or only named by the reaction (CDXML), is never removed (decision 4).
//   5. Putting the box in the document and taking it out never attaches a loose charge sign to an atom (decision 3).
//   6. Save, export, Copy As and a plugin's read never see an untouched box or one being edited that is empty
//      (decision 8; the desktop autosave and quit flush are in MainWindow.saveMidEdit.dom.test.tsx). A plugin's write
//      lands while the box stays open, and a blank tab stays pristine after a box was left untouched.
// Real pointer, key and input events through the mounted main window (sessionDrivers), on every platform.
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  applyPatches, type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MoleculeObject, type TextObject
} from "@chemdraft/chem-core";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import type { PluginCommandContext } from "@chemdraft/plugin-api";
import { activateDocumentTabCommandId } from "./commands";
import {
  applyChargeToolAtPoint, createNativeSavePayload, createPhase4Document, groupSelectedDocumentObjects,
  insertNativeArtGraphicObject, insertNativeTemplateMolecule, insertNativeTextObject, selectDocumentObjects
} from "./documentWorkflow";
import { forceDocumentHistoryCommandId } from "./editHistoryRouting";
import type { DesktopPluginRuntime } from "./plugins/createPluginRuntime";
import { mountSessionHost, SESSION_PLATFORMS, type SessionHost, type SessionPlatform, type SessionPoint } from "./testSupport/sessionDrivers";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
const captured = vi.hoisted(() => ({ runtime: undefined as DesktopPluginRuntime | undefined, copied: [] as string[] }));
vi.mock("./plugins/createPluginRuntime", async original => {
  const actual = await original<typeof import("./plugins/createPluginRuntime")>();
  return { ...actual, createPluginRuntime: (options: import("./plugins/createPluginRuntime").DesktopPluginRuntimeOptions) => {
    captured.runtime = actual.createPluginRuntime(options);
    return captured.runtime;
  } };
});
vi.mock("./clipboard", async original => ({
  ...await original<typeof import("./clipboard")>(),
  writeClipboardText: async (text: string) => { captured.copied.push(text); return true; }
}));

const MOUSE = 1;
const SIZE_24 = "text.size.24";
const SIZE_24_PX = 32;
const RED = "text.color.red";
const RED_HEX = "#b3261e";
const PLACE_AT = { x: 140, y: 160 };
const AWAY = { x: 60, y: 900 };
const PORTRAIT = "page.setOrientation.portrait";
const LANDSCAPE = "page.setOrientation.landscape";

function textsIn(document: ChemDraftDocument): TextObject[] {
  return document.pages[0].objects.filter((object): object is TextObject => object.type === "text");
}

function texts(host: SessionHost): TextObject[] {
  return textsIn(host.document());
}

function onlyText(host: SessionHost): TextObject {
  const all = texts(host);
  expect(all).toHaveLength(1);
  return all[0]!;
}

function editor(host: SessionHost): HTMLTextAreaElement | null {
  return host.container.querySelector<HTMLTextAreaElement>(".text-object-editor");
}

/** The box open in the editor, as its view shows it: id, frame (page units), sizing mode, text and box style. */
function openBox(host: SessionHost) {
  const textarea = editor(host);
  if (!textarea) throw new Error("Expected the text editor.");
  const id = textarea.closest("[data-object-id]")?.getAttribute("data-object-id") ?? "";
  const view = host.container.querySelector<HTMLElement>(`.text-object[data-object-id="${id}"]`);
  if (!view) throw new Error("Expected the open box's view.");
  const page = host.document().pages[0];
  const at = (value: string, size: number) => Math.round(parseFloat(value) * size / 100 * 1e6) / 1e6;
  return { id, x: at(view.style.left, page.width), y: at(view.style.top, page.height), width: at(view.style.width, page.width),
    sizingMode: view.dataset.textSizingMode, text: textarea.value, fontSize: view.style.fontSize, color: view.style.color };
}

/** The ink the open editor paints for its text, run by run (the edit preview). */
function openBoxInk(host: SessionHost): string {
  return host.container.querySelector(".text-object-edit-preview")?.innerHTML ?? "";
}

/** The new box nothing is typed in: open in its editor, and not in the document. */
function expectUntouched(host: SessionHost, text = "Text") {
  expect(texts(host).filter(box => box.id === openBox(host).id)).toEqual([]);
  expect(openBox(host).text).toBe(text);
}

function setValue(textarea: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
}

function input(textarea: HTMLTextAreaElement, value: string, inputType: string) {
  setValue(textarea, value);
  textarea.setSelectionRange(value.length, value.length);
  textarea.dispatchEvent(new InputEvent("input", {
    bubbles: true, inputType, data: value, isComposing: inputType !== "insertFromComposition"
  }));
}

async function type(host: SessionHost, value: string, inputType = "insertText") {
  const textarea = editor(host);
  if (!textarea) throw new Error("Expected the text editor.");
  await act(async () => {
    setValue(textarea, value);
    textarea.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
  });
}

/** A click with the Text tool on bare paper: the press places the box, the release leaves it as the click's. */
async function clickPlace(host: SessionHost, at: SessionPoint = PLACE_AT) {
  await host.command("tool.text");
  host.separatePresses();
  await host.pointer(host.page(), "pointerdown", at, MOUSE);
  await host.pointerToOwner("pointerup", at, MOUSE);
  await host.flushFrames();
  expect(editor(host)).not.toBeNull();
}

/** A Text tool press dragged out to `to`. */
async function dragPlace(host: SessionHost, at: SessionPoint, to: SessionPoint) {
  await host.command("tool.text");
  host.separatePresses();
  await host.pointer(host.page(), "pointerdown", at, MOUSE);
  await host.pointerToOwner("pointermove", { x: at.x + 40, y: at.y + 10 }, MOUSE);
  await host.pointerToOwner("pointermove", to, MOUSE);
  await host.pointerToOwner("pointerup", to, MOUSE);
  await host.flushFrames();
  expect(editor(host)).not.toBeNull();
  expect(openBox(host)).toMatchObject({ x: at.x, y: at.y, width: to.x - at.x, sizingMode: "fixed-width" });
}

async function clickAway(host: SessionHost) {
  await host.pointer(host.page(), "pointerdown", AWAY, MOUSE);
  await host.pointerToOwner("pointerup", AWAY, MOUSE);
  await host.flushFrames();
}

/** Opens an existing box's editor with the Text tool, as a press on its painted glyphs does. */
async function openExisting(host: SessionHost, box: TextObject) {
  await host.command("tool.text");
  host.separatePresses();
  const glyph = host.container.querySelector(`[data-page-svg-object-visual="${box.id}"] text`);
  if (!glyph) throw new Error("Expected the painted text.");
  const point = { x: box.x + 8, y: box.y + box.height / 2 };
  await host.pointer(glyph, "pointerdown", point, MOUSE);
  await host.pointerToOwner("pointerup", point, MOUSE);
  await host.flushFrames();
  expect(editor(host)).not.toBeNull();
}

/** The ways a new box's edit ends, other than Escape which the tests below also use. */
const ENDINGS = ["Escape", "click-away", "tool switch", "tab switch"] as const;
async function endEdit(host: SessionHost, ending: typeof ENDINGS[number]) {
  if (ending === "Escape") await host.key("Escape");
  else if (ending === "click-away") await clickAway(host);
  else if (ending === "tool switch") await host.command("tool.select");
  else {
    const tab = host.activeTabId();
    await host.command("document.new");
    expect(host.activeTabId()).not.toBe(tab);
    await host.command(activateDocumentTabCommandId(tab));
    expect(host.activeTabId()).toBe(tab);
  }
  await host.flushFrames();
  expect(editor(host)).toBeNull();
}

function withTexts(...boxes: Array<{ at: SessionPoint; text: string }>): ChemDraftDocument {
  let document = createPhase4Document("Empty text box");
  for (const box of boxes) document = insertNativeTextObject(document, box.at, box.text);
  return selectDocumentObjects(document, document.pages[0].id, []);
}

/** Nothing of a removed new box is left: no box, no Undo or Redo entry, the file as unchanged as it was. */
async function expectNoTrace(host: SessionHost, initial: ChemDraftDocument) {
  expect(host.document().pages[0].objects).toEqual(initial.pages[0].objects);
  expect(host.canUndo()).toBe(false);
  expect(host.canRedo()).toBe(false);
  expect(host.dirty()).toBe(false);
  await host.historyStacks({ past: 0, future: 0 });
}

/** Save, off the desktop runtime, downloads the file: the text boxes of the page it wrote. */
async function savedTexts(host: SessionHost): Promise<string[]> {
  const saved: Blob[] = [];
  const urls = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
  const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  Object.assign(URL, { createObjectURL: (blob: Blob) => { saved.push(blob); return "blob:saved"; }, revokeObjectURL: () => {} });
  try {
    await host.command("document.save");
    await host.flushFrames();
  } finally {
    Object.assign(URL, urls);
    anchorClick.mockRestore();
  }
  expect(saved).toHaveLength(1);
  return textsIn(openChemDraftPayload(await saved[0]!.text()).document!).map(box => box.text);
}

describe.each(SESSION_PLATFORMS)("a new text box that is left untouched removes itself (%s)", platform => {
  const blank = () => createPhase4Document("Untouched box");
  const mount = (document: ChemDraftDocument = blank()) => mountSessionHost({ document, platform });

  it.each(ENDINGS)("placed by a click, it is gone when its edit ends by %s, with no trace", async ending => {
    const initial = blank();
    const host = await mount(initial);
    try {
      await clickPlace(host);
      expectUntouched(host);
      await endEdit(host, ending);
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it.each(ENDINGS)("dragged out, it is gone when its edit ends by %s, with no trace", async ending => {
    const initial = blank();
    const host = await mount(initial);
    try {
      await dragPlace(host, { x: 100, y: 120 }, { x: 484, y: 160 });
      expectUntouched(host);
      await endEdit(host, ending);
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it("dragged out, then typed in: it goes in the document at the dragged frame, as one Undo entry", async () => {
    const host = await mount();
    try {
      await dragPlace(host, { x: 100, y: 120 }, { x: 484, y: 160 });
      await type(host, "Note");
      expect(onlyText(host)).toMatchObject({ x: 100, y: 120, width: 384, text: "Note", style: { textBoxSizingMode: "fixed-width" } });
      await clickAway(host);
      await host.historyStacks({ past: 1, future: 0 });
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
    } finally { await host.dispose(); }
  });

  it("is gone when another box's edit starts (a double-click on it), and that box opens", async () => {
    const initial = withTexts({ at: { x: 200, y: 400 }, text: "Note" });
    const host = await mount(initial);
    try {
      await clickPlace(host);
      expectUntouched(host);
      expect(texts(host)).toHaveLength(1);
      const note = texts(host).find(box => box.text === "Note")!;
      const glyph = host.container.querySelector(`[data-page-svg-object-visual="${note.id}"] text`)!;
      // The double-click event itself, as the second press of a double-click delivers it while the new box is open.
      await act(async () => {
        glyph.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, button: 0, clientX: note.x + 8, clientY: note.y + 8 }));
      });
      await host.flushFrames();
      // Only the old box is left, open for editing; the new one left no entry.
      expect(onlyText(host).id).toBe(note.id);
      expect(editor(host)?.value).toBe("Note");
      await host.key("Escape");
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it("is gone when the press that starts another box's edit reaches the page", async () => {
    const initial = withTexts({ at: { x: 200, y: 400 }, text: "Note" });
    const host = await mount(initial);
    try {
      await clickPlace(host);
      const note = texts(host).find(box => box.text === "Note")!;
      const glyph = host.container.querySelector(`[data-page-svg-object-visual="${note.id}"] text`)!;
      const point = { x: note.x + 8, y: note.y + note.height / 2 };
      await host.pointer(glyph, "pointerdown", point, MOUSE);
      await host.pointerToOwner("pointerup", point, MOUSE);
      await host.flushFrames();
      expect(onlyText(host).id).toBe(note.id);
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it("only clicking in the placeholder, or moving the caret, is not typing: the box still goes", async () => {
    const initial = blank();
    const host = await mount(initial);
    try {
      await clickPlace(host);
      const textarea = editor(host)!;
      // A press inside the editor clears the placeholder's pending state, as does a selection.
      await host.pointer(textarea, "pointerdown", { x: 150, y: 170 }, MOUSE);
      await host.pointerToOwner("pointerup", { x: 150, y: 170 }, MOUSE);
      await act(async () => {
        textarea.setSelectionRange(1, 1);
        textarea.dispatchEvent(new Event("select", { bubbles: true }));
        textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
      });
      await act(async () => {
        textarea.setSelectionRange(0, 4);
        textarea.dispatchEvent(new Event("select", { bubbles: true }));
      });
      expectUntouched(host);
      await host.key("Escape");
      expect(editor(host)).toBeNull();
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it.each(ENDINGS)("typing the word Text is typing: the box stays when its edit ends by %s", async ending => {
    const host = await mount();
    try {
      await clickPlace(host);
      await type(host, "Tex");
      await type(host, "Text");
      expect(onlyText(host).text).toBe("Text");
      await endEdit(host, ending);
      expect(onlyText(host).text).toBe("Text");
      await host.historyStacks({ past: 1, future: 0 });
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
      await host.command("edit.redo");
      expect(onlyText(host).text).toBe("Text");
    } finally { await host.dispose(); }
  });

  it("pasting the word Text over the placeholder is typing too", async () => {
    const host = await mount();
    try {
      await clickPlace(host);
      // A paste of "Text" over the selected placeholder reports a change that leaves the text as it was.
      const textarea = editor(host)!;
      textarea.setSelectionRange(0, 4);
      await act(async () => {
        const paste = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(paste, "clipboardData", { value: { getData: () => "Text" } });
        textarea.dispatchEvent(paste);
      });
      expect(onlyText(host).text).toBe("Text");
      await host.key("Escape");
      expect(onlyText(host).text).toBe("Text");
      await host.historyStacks({ past: 1, future: 0 });
    } finally { await host.dispose(); }
  });

  // Decision 7: the editor's own Undo back to the untouched placeholder takes the box out of the document again.
  it("the editor's own Undo back to the placeholder is untouched again: the box goes with no trace, and Redo brings it in", async () => {
    const initial = blank();
    const host = await mount(initial);
    try {
      await clickPlace(host);
      await type(host, "Note");
      expect(onlyText(host).text).toBe("Note");
      await type(host, "Text", "historyUndo");
      expectUntouched(host);
      expect(host.dirty()).toBe(false);
      await type(host, "Note", "historyRedo");
      expect(onlyText(host).text).toBe("Note");
      await type(host, "Text", "historyUndo");
      await host.key("Escape");
      expect(editor(host)).toBeNull();
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it("Escape keeps typed text as text, and a lone element symbol becomes an atom as before", async () => {
    const host = await mount();
    try {
      await clickPlace(host);
      await type(host, "N");
      await host.key("Escape");
      expect(onlyText(host).text).toBe("N");
      expect(host.document().pages[0].objects.filter(object => object.type === "molecule")).toHaveLength(0);
    } finally { await host.dispose(); }

    const atom = await mount();
    try {
      await clickPlace(atom);
      await type(atom, "N");
      await clickAway(atom);
      expect(texts(atom)).toEqual([]);
      expect(atom.document().pages[0].objects.filter(object => object.type === "molecule")).toHaveLength(1);
      // The atom and its box are one Undo entry, as the box's typing is.
      await atom.historyStacks({ past: 1, future: 0 });
    } finally { await atom.dispose(); }
  });
});

describe.each(SESSION_PLATFORMS)("a text box emptied by the user removes itself (%s)", platform => {
  const mount = (document: ChemDraftDocument) => mountSessionHost({ document, platform });

  it("a new box typed into and emptied is gone, with no trace", async () => {
    const initial = createPhase4Document("Emptied new box");
    const host = await mount(initial);
    try {
      await clickPlace(host);
      await type(host, "abc");
      expect(onlyText(host).text).toBe("abc");
      await type(host, "");
      // Emptied, it is out of the document again while its editor stays open.
      expectUntouched(host, "");
      await host.key("Escape");
      expect(editor(host)).toBeNull();
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  // Decision 1: white space is text. Typing a space is real input, and a box of spaces stays.
  it.each(["   ", " \n\t "])("a new box left as %j stays: white space is text", async value => {
    const host = await mount(createPhase4Document("White space"));
    try {
      await clickPlace(host);
      await type(host, value);
      expect(onlyText(host).text).toBe(value);
      await host.key("Escape");
      expect(editor(host)).toBeNull();
      expect(onlyText(host).text).toBe(value);
      await host.historyStacks({ past: 1, future: 0 });
    } finally { await host.dispose(); }
  });

  it.each(ENDINGS)("an old box emptied is gone when its edit ends by %s, as one Undo entry", async ending => {
    const initial = withTexts({ at: { x: 200, y: 300 }, text: "Note" });
    const original = textsIn(initial)[0]!;
    const host = await mount(initial);
    try {
      await openExisting(host, original);
      await type(host, "");
      await endEdit(host, ending);
      expect(texts(host)).toEqual([]);
      await host.historyStacks({ past: 1, future: 0 });
      expect(host.dirty()).toBe(true);
      await host.command("edit.undo");
      // Back as it was: the same text and style, not a box the edit had emptied.
      expect(onlyText(host)).toMatchObject({ id: original.id, text: "Note", style: original.style, x: original.x, y: original.y });
      expect(host.canUndo()).toBe(false);
      await host.command("edit.redo");
      expect(texts(host)).toEqual([]);
      expect(host.canRedo()).toBe(false);
      await host.command("edit.undo");
      expect(onlyText(host).text).toBe("Note");
    } finally { await host.dispose(); }
  });

  it("an old box left with only white space stays, its edit one Undo entry", async () => {
    const initial = withTexts({ at: { x: 200, y: 300 }, text: "Note" });
    const original = textsIn(initial)[0]!;
    const host = await mount(initial);
    try {
      await openExisting(host, original);
      await type(host, "  \n ");
      await clickAway(host);
      expect(onlyText(host)).toMatchObject({ id: original.id, text: "  \n " });
      await host.historyStacks({ past: 1, future: 0 });
      await host.command("edit.undo");
      expect(onlyText(host).text).toBe("Note");
    } finally { await host.dispose(); }
  });

  it("an old box edited but not emptied stays, and one opened and left alone adds no entry", async () => {
    const initial = withTexts({ at: { x: 200, y: 300 }, text: "Note" });
    const original = textsIn(initial)[0]!;
    const host = await mount(initial);
    try {
      await openExisting(host, original);
      await clickAway(host);
      expect(onlyText(host).text).toBe("Note");
      await host.historyStacks({ past: 0, future: 0 });
      expect(host.dirty()).toBe(false);
      await openExisting(host, original);
      await type(host, "Other");
      await clickAway(host);
      expect(onlyText(host).text).toBe("Other");
      await host.historyStacks({ past: 1, future: 0 });
    } finally { await host.dispose(); }
  });

  it("an earlier Undo entry and the changed file stay as they were when a new box is removed", async () => {
    const initial = createPhase4Document("Earlier entry");
    const host = await mount(initial);
    try {
      await clickPlace(host, { x: 100, y: 100 });
      await type(host, "Kept");
      await host.key("Escape");
      const afterFirst = host.document();
      await host.historyStacks({ past: 1, future: 0 });
      expect(host.dirty()).toBe(true);

      await clickPlace(host, { x: 300, y: 300 });
      expectUntouched(host);
      expect(onlyText(host).text).toBe("Kept");
      await host.key("Escape");
      expect(host.document().pages[0].objects).toEqual(afterFirst.pages[0].objects);
      expect(host.dirty()).toBe(true);
      await host.historyStacks({ past: 1, future: 0 });
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
      await host.command("edit.redo");
      expect(onlyText(host).text).toBe("Kept");
    } finally { await host.dispose(); }
  });

  it("emptying an old box, then undoing, leaves Redo to remove it again", async () => {
    const initial = withTexts({ at: { x: 200, y: 300 }, text: "Note" }, { at: { x: 200, y: 500 }, text: "Other" });
    const original = textsIn(initial)[0]!;
    const host = await mount(initial);
    try {
      await openExisting(host, original);
      await type(host, "");
      await clickAway(host);
      expect(texts(host).map(box => box.text)).toEqual(["Other"]);
      await host.command("edit.undo");
      expect(texts(host).map(box => box.text).sort()).toEqual(["Note", "Other"]);
      await host.command("edit.redo");
      expect(texts(host).map(box => box.text)).toEqual(["Other"]);
    } finally { await host.dispose(); }
  });
});

describe.each(SESSION_PLATFORMS)("a box stays while its edit goes on, styled from the toolbar before typing (%s)", platform => {
  const mount = () => mountSessionHost({ document: createPhase4Document("Style first"), platform });

  /** A toolbar command from a floating toolbar window: it takes the focus, the editor blurs, and the edit goes on. */
  async function fromToolbar(host: SessionHost, commandId: string) {
    const focus = vi.spyOn(window.document, "hasFocus").mockReturnValue(false);
    try {
      await act(async () => { editor(host)!.blur(); });
      await host.command(commandId);
    } finally { focus.mockRestore(); }
    await host.flushFrames();
    expect(editor(host)).not.toBeNull();
    await act(async () => { editor(host)!.focus(); });
  }

  it("a size chosen while the box is untouched keeps it open, beside the document, and typing then takes the size", async () => {
    const host = await mount();
    try {
      await clickPlace(host);
      await fromToolbar(host, SIZE_24);
      // The placeholder is selected, so the size is the selection's (its run): the editor paints it so.
      expectUntouched(host);
      expect(openBoxInk(host)).toContain(`font-size="${SIZE_24_PX}"`);
      await host.historyStacks({ past: 0, future: 0 });
      await type(host, "Hello");
      expect(onlyText(host)).toMatchObject({ text: "Hello", spans: [{ text: "Hello", style: { fontSizePx: SIZE_24_PX } }] });
      await host.key("Escape");
      expect(onlyText(host)).toMatchObject({ text: "Hello", spans: [{ text: "Hello", style: { fontSizePx: SIZE_24_PX } }] });
      await host.historyStacks({ past: 1, future: 0 });
    } finally { await host.dispose(); }
  });

  it("a colour chosen while the box is untouched colours it, and typing then takes the colour", async () => {
    const host = await mount();
    try {
      await clickPlace(host);
      await fromToolbar(host, RED);
      // The placeholder is selected, so the colour is its run's, as a size is.
      expectUntouched(host);
      expect(openBoxInk(host)).toContain(RED_HEX);
      await host.historyStacks({ past: 0, future: 0 });
      await type(host, "Hi");
      expect(onlyText(host)).toMatchObject({ text: "Hi", spans: [{ text: "Hi", style: { color: RED_HEX } }] });
      await host.key("Escape");
      expect(onlyText(host)).toMatchObject({ text: "Hi", spans: [{ text: "Hi", style: { color: RED_HEX } }] });
      await host.historyStacks({ past: 1, future: 0 });
    } finally { await host.dispose(); }
  });

  it("a size chosen on an emptied box keeps it, and typing then takes the size", async () => {
    const host = await mount();
    try {
      await clickPlace(host);
      await type(host, "");
      await host.command(SIZE_24);
      expect(editor(host)).not.toBeNull();
      expectUntouched(host, "");
      expect(openBox(host).fontSize).toContain(`${SIZE_24_PX}px`);
      await type(host, "Hi");
      await host.key("Escape");
      expect(onlyText(host)).toMatchObject({ text: "Hi", style: { fontSizePx: SIZE_24_PX } });
    } finally { await host.dispose(); }
  });

  it("a styled and coloured box never typed in still goes when its edit ends, with no trace", async () => {
    const initial = createPhase4Document("Style first");
    const host = await mount();
    try {
      await clickPlace(host);
      await host.command(SIZE_24);
      await host.command(RED);
      expect(editor(host)).not.toBeNull();
      await host.key("Escape");
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });
});

describe.each(SESSION_PLATFORMS)("only the box whose edit ended is touched (%s)", platform => {
  it("other empty text objects stay, a condition text included", async () => {
    let document = withTexts({ at: { x: 200, y: 200 }, text: "Empty" }, { at: { x: 200, y: 260 }, text: "Blank" },
      { at: { x: 200, y: 320 }, text: "Conditions" }, { at: { x: 200, y: 380 }, text: "Keep" });
    const [empty, blank, conditions] = textsIn(document);
    const withArrow = insertNativeArtGraphicObject(document, { x: 300, y: 500 }, "tool.art.arrow");
    const arrow = withArrow.pages[0].objects.find(object => object.type === "graphic")!;
    document = applyPatches(withArrow, [
      { op: "updateObject", objectId: empty!.id, changes: { text: "" } },
      { op: "updateObject", objectId: blank!.id, changes: { text: "  " } },
      { op: "updateObject", objectId: conditions!.id, changes: { text: "", arrowAttachment: {
        kind: "conditions", parentObjectId: arrow.id, side: "above", offset: { x: 0, y: -8 },
        frame: { origin: { x: 300, y: 500 }, tangent: { x: 1, y: 0 }, normal: { x: 0, y: -1 } }
      } } }
    ], { now: phase4Timestamp });
    document = selectDocumentObjects(document, document.pages[0].id, []);
    const host = await mountSessionHost({ document, platform });
    // The arrow re-derives its condition text's frame as the document is installed, so the boxes are read from the host.
    const before = texts(host);
    expect(before.map(box => box.text).sort()).toEqual(["", "", "  ", "Keep"]);
    try {
      // A new box placed and removed, and the box "Keep" opened, emptied and removed: the three empties stay.
      await clickPlace(host, { x: 500, y: 300 });
      await host.key("Escape");
      expect(texts(host)).toEqual(before);
      await openExisting(host, before.find(box => box.text === "Keep")!);
      await type(host, "");
      await clickAway(host);
      expect(texts(host).map(box => box.id).sort()).toEqual(before.filter(box => box.text !== "Keep").map(box => box.id).sort());
      expect(texts(host).map(box => box.text).sort()).toEqual(["", "", "  "]);
      expect(texts(host).some(box => box.arrowAttachment)).toBe(true);
    } finally { await host.dispose(); }
  });

  // Decision 4: a CDXML reaction names its conditions text in `conditionsTextObjectIds` only; emptied, it stays, and it
  // is saved while it is being edited.
  it("a text a reaction names as its conditions, with no arrow attachment, stays when emptied", async () => {
    let document = withTexts({ at: { x: 200, y: 300 }, text: "Conditions" });
    const conditions = textsIn(document)[0]!;
    const reaction: DocumentObject = { id: "rxn_conditions", type: "reaction", x: 0, y: 0, width: 10, height: 10, rotation: 0,
      style: {}, components: [], conditionsTextObjectIds: [conditions.id], mappingState: "unknown" };
    document = applyPatches(document, [{ op: "addObject", pageId: document.pages[0].id, object: reaction }], { now: phase4Timestamp });
    const host = await mountSessionHost({ document: selectDocumentObjects(document, document.pages[0].id, []), platform });
    try {
      const box = onlyText(host);
      expect(box.arrowAttachment).toBeUndefined();
      await openExisting(host, box);
      await type(host, "");
      expect(await savedTexts(host)).toEqual([""]);
      await clickAway(host);
      expect(onlyText(host)).toMatchObject({ id: conditions.id, text: "" });
    } finally { await host.dispose(); }
  });
});

describe.each(SESSION_PLATFORMS)("a box emptied in a group takes only itself (%s)", platform => {
  it("emptying one of two grouped boxes leaves the other, ungrouped and unmoved, and Undo restores the group", async () => {
    const boxes = withTexts({ at: { x: 200, y: 300 }, text: "Note" }, { at: { x: 200, y: 500 }, text: "Other" });
    const [note, other] = textsIn(boxes);
    const initial = groupSelectedDocumentObjects(selectDocumentObjects(boxes, boxes.pages[0].id, [note!.id, other!.id]));
    expect(initial.pages[0].objects.some(object => object.type === "group")).toBe(true);
    const host = await mountSessionHost({ document: initial, platform });
    try {
      await openExisting(host, note!);
      await type(host, "");
      await clickAway(host);
      expect(host.document().pages[0].objects.map(object => object.id)).toEqual([other!.id]);
      expect(onlyText(host)).toMatchObject({ text: "Other", x: other!.x, y: other!.y });
      await host.historyStacks({ past: 1, future: 0 });
      await host.command("edit.undo");
      expect(host.document().pages[0].objects).toEqual(initial.pages[0].objects);
      await host.command("edit.redo");
      expect(host.document().pages[0].objects.map(object => object.id)).toEqual([other!.id]);
    } finally { await host.dispose(); }
  });
});

describe.each(SESSION_PLATFORMS)("no Undo entry is rewritten (%s)", platform => {
  const hasBox = (document: ChemDraftDocument) => textsIn(document).length > 0;
  const mount = (title = "Orientation") => mountSessionHost({ document: createPhase4Document(title), platform });

  it("page to landscape and back to portrait while a new box is untouched: two Undo steps, neither showing the box", async () => {
    const host = await mount();
    try {
      await clickPlace(host);
      await host.command(LANDSCAPE);
      await host.command(PORTRAIT);
      await clickAway(host);
      expect(texts(host)).toEqual([]);
      const { past } = await host.historyStacks({ past: 2, future: 0 });
      expect(past.some(hasBox)).toBe(false);
      expect(past[0]!.pages[0].layout).not.toEqual(host.document().pages[0].layout);
    } finally { await host.dispose(); }
  });

  it("page to landscape, then leaving the untouched box: one Undo step, not showing the box", async () => {
    const initial = createPhase4Document("Orientation");
    const host = await mountSessionHost({ document: initial, platform });
    try {
      await clickPlace(host);
      await host.command(LANDSCAPE);
      await clickAway(host);
      expect(texts(host)).toEqual([]);
      const { past } = await host.historyStacks({ past: 1, future: 0 });
      expect(past.some(hasBox)).toBe(false);
      expect(past[0]!.pages[0].objects).toEqual(initial.pages[0].objects);
      expect(host.dirty()).toBe(true);
    } finally { await host.dispose(); }
  });

  it("Redo there when the box was placed is still there after it goes untouched", async () => {
    const host = await mount("Redo");
    try {
      await host.command(LANDSCAPE);
      await host.command("edit.undo");
      await host.historyStacks({ past: 0, future: 1 });
      await clickPlace(host);
      await clickAway(host);
      expect(texts(host)).toEqual([]);
      await host.historyStacks({ past: 0, future: 1 });
    } finally { await host.dispose(); }
  });

  it("Redo comes back only if nothing else was recorded: a change made while the box was open clears it", async () => {
    const host = await mount("Redo");
    try {
      await host.command(LANDSCAPE);
      await host.command("edit.undo");
      await clickPlace(host);
      await host.command(LANDSCAPE);
      await clickAway(host);
      await host.historyStacks({ past: 1, future: 0 });
    } finally { await host.dispose(); }
  });

  // Decision 6: Undo with an untouched box open only takes the box away. The Undo key in the editor is the editor's own
  // (decision 7); this is the Undo command from a palette or the menu, with the editor's window unfocused, or forced.
  it.each(["palette", "forced"] as const)("Undo (%s) with an untouched box open only takes the box away, keeping both stacks", async route => {
    const host = await mount("Undo dismisses");
    try {
      await host.command(LANDSCAPE);
      await host.command(PORTRAIT);
      await host.command("edit.undo");
      await host.historyStacks({ past: 1, future: 1 });
      const landscape = host.document().pages[0].layout;
      await clickPlace(host);
      if (route === "forced") await host.command(forceDocumentHistoryCommandId("edit.undo"));
      else {
        const focus = vi.spyOn(window.document, "hasFocus").mockReturnValue(false);
        try {
          await act(async () => { editor(host)!.blur(); });
          expect(editor(host)).not.toBeNull();
          await host.command("edit.undo");
        } finally { focus.mockRestore(); }
      }
      await host.flushFrames();
      expect(editor(host)).toBeNull();
      expect(texts(host)).toEqual([]);
      expect(host.document().pages[0].layout).toEqual(landscape);
      await host.historyStacks({ past: 1, future: 1 });
      expect(host.canRedo()).toBe(true);
      await host.command("edit.redo");
      expect(host.document().pages[0].layout).not.toEqual(landscape);
      await host.historyStacks({ past: 2, future: 0 });
    } finally { await host.dispose(); }
  });

  it("Redo with an untouched box open takes the box away and steps forward", async () => {
    const host = await mount("Redo dismisses");
    try {
      await host.command(LANDSCAPE);
      await host.command("edit.undo");
      const portrait = host.document().pages[0].layout;
      await clickPlace(host);
      await host.command(forceDocumentHistoryCommandId("edit.redo"));
      expect(editor(host)).toBeNull();
      expect(texts(host)).toEqual([]);
      expect(host.document().pages[0].layout).not.toEqual(portrait);
      await host.historyStacks({ past: 1, future: 0 });
    } finally { await host.dispose(); }
  });

  // Decision 5: typing an intervening change recorded stays recoverable.
  it("Note typed, page to landscape, the box emptied and left: Undo steps through Note on landscape, Note on portrait, no box", async () => {
    const host = await mount("Recoverable");
    try {
      const portrait = host.document().pages[0].layout;
      await clickPlace(host);
      await type(host, "Note");
      await host.command(LANDSCAPE);
      const landscape = host.document().pages[0].layout;
      expect(landscape).not.toEqual(portrait);
      expect(editor(host)?.value).toBe("Note");
      await type(host, "");
      await clickAway(host);
      expect(texts(host)).toEqual([]);
      await host.historyStacks({ past: 3, future: 0 });

      await host.command("edit.undo");
      expect(onlyText(host).text).toBe("Note");
      expect(host.document().pages[0].layout).toEqual(landscape);
      await host.command("edit.undo");
      expect(onlyText(host).text).toBe("Note");
      expect(host.document().pages[0].layout).toEqual(portrait);
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
      expect(host.canUndo()).toBe(false);
      await host.command("edit.redo");
      await host.command("edit.redo");
      await host.command("edit.redo");
      expect(texts(host)).toEqual([]);
      expect(host.document().pages[0].layout).toEqual(landscape);
    } finally { await host.dispose(); }
  });
});

describe.each(SESSION_PLATFORMS)("composition as the first input in a new box (%s)", platform => {
  it.each([
    { name: "an accent", drafts: [] as string[], lastDraft: "´", committed: "é", batchEnd: false },
    { name: "an accent", drafts: [] as string[], lastDraft: "´", committed: "é", batchEnd: true },
    { name: "Japanese after several updates", drafts: ["n", "ni"], lastDraft: "に", committed: "日", batchEnd: false },
    { name: "Japanese after several updates", drafts: ["n", "ni"], lastDraft: "に", committed: "日", batchEnd: true }
  ])("$name keeps the editor open through WebKit's three ending inputs (batched ending: $batchEnd)", async ({ drafts, lastDraft, committed, batchEnd }) => {
    const host = await mountSessionHost({ document: createPhase4Document("First-input composition"), platform });
    try {
      await clickPlace(host);
      const textarea = editor(host)!;
      await act(async () => { textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
      for (const draft of drafts) await act(async () => { input(textarea, draft, "insertCompositionText"); });
      await act(async () => { input(textarea, lastDraft, "insertCompositionText"); });
      if (batchEnd) {
        await act(async () => {
          input(textarea, "", "deleteCompositionText");
          expect(textarea.value).toBe("");
          textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: committed }));
          input(textarea, committed, "insertFromComposition");
        });
      } else {
        await act(async () => {
          input(textarea, "", "deleteCompositionText");
          expect(textarea.value).toBe("");
        });
        await act(async () => { textarea.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: committed })); });
        await act(async () => { input(textarea, committed, "insertFromComposition"); });
      }
      expect(editor(host)).toBe(textarea);
      expect(textarea).toBe(document.activeElement);
      expect(textarea.value).toBe(committed);
      expect(textarea.selectionStart).toBe(committed.length);
      expect(textarea.selectionEnd).toBe(committed.length);
      await type(host, `${committed}!`);
      expect(onlyText(host).text).toBe(`${committed}!`);
      await clickAway(host);
      expect(onlyText(host).text).toBe(`${committed}!`);
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
      expect(host.canUndo()).toBe(false);
    } finally { await host.dispose(); }
  });

  it("stays open when one letter is deleted and another is typed", async () => {
    const host = await mountSessionHost({ document: createPhase4Document("Delete and retype"), platform });
    try {
      await clickPlace(host);
      const textarea = editor(host)!;
      await type(host, "a");
      await type(host, "", "deleteContentBackward");
      expect(editor(host)).toBe(textarea);
      expect(textarea).toBe(document.activeElement);
      await type(host, "b");
      expect(editor(host)).toBe(textarea);
      expect(textarea).toBe(document.activeElement);
      expect(onlyText(host).text).toBe("b");
    } finally { await host.dispose(); }
  });
});

describe.each(SESSION_PLATFORMS)("Escape during an input method composition (%s)", platform => {
  it.each([{ isComposing: true, keyCode: 0 }, { isComposing: false, keyCode: 229 }])(
    "only dismisses the composition, %j: the editor stays open and the box stays", async flags => {
      const host = await mountSessionHost({ document: createPhase4Document("Composition"), platform });
      try {
        await clickPlace(host);
        const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...flags } as KeyboardEventInit);
        Object.defineProperty(escape, "keyCode", { value: flags.keyCode });
        await act(async () => { editor(host)!.dispatchEvent(escape); });
        await host.flushFrames();
        expect(editor(host)).not.toBeNull();
        expectUntouched(host);
        // The next Escape is a plain one: it closes the editor, and the untouched box goes.
        await host.key("Escape");
        expect(editor(host)).toBeNull();
        expect(texts(host)).toEqual([]);
      } finally { await host.dispose(); }
    });
});

/** A click with the Select tool on a box's painted text, then Delete: the box (or its group) goes as one Undo entry. */
async function selectAndDelete(host: SessionHost, box: TextObject) {
  await host.command("tool.select");
  host.separatePresses();
  const glyph = host.container.querySelector(`[data-page-svg-object-visual="${box.id}"] text`);
  if (!glyph) throw new Error("Expected the painted text.");
  const point = { x: box.x + 8, y: box.y + box.height / 2 };
  await host.pointer(glyph, "pointerdown", point, MOUSE);
  await host.pointerToOwner("pointerup", point, MOUSE);
  await host.flushFrames();
  await host.key("Delete");
  await host.flushFrames();
}

describe.each(SESSION_PLATFORMS)("a new box that reuses the id of a deleted one leaves the deleted one's Undo entries alone (%s)", platform => {
  it("Hello typed, deleted, then a new untouched box of the same id: Undo brings Hello back with its text", async () => {
    const host = await mountSessionHost({ document: createPhase4Document("Reused id"), platform });
    try {
      await clickPlace(host);
      await type(host, "Hello");
      await clickAway(host);
      const hello = onlyText(host);
      expect(hello.text).toBe("Hello");
      await selectAndDelete(host, hello);
      expect(texts(host)).toEqual([]);
      await host.historyStacks({ past: 2, future: 0 });

      await clickPlace(host);
      // The new box takes the id the deleted one had: the history holds that id in older entries.
      expect(openBox(host).id).toBe(hello.id);
      await clickAway(host);
      expect(texts(host)).toEqual([]);

      await host.command("edit.undo");
      expect(onlyText(host)).toMatchObject({ id: hello.id, text: "Hello" });
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
      expect(host.canUndo()).toBe(false);
      await host.command("edit.redo");
      expect(onlyText(host)).toMatchObject({ id: hello.id, text: "Hello" });
      await host.command("edit.redo");
      expect(texts(host)).toEqual([]);
      expect(host.canRedo()).toBe(false);
      await host.historyStacks({ past: 2, future: 0 });
    } finally { await host.dispose(); }
  });

  it("the older box was inside a group: Undo brings the group back with both boxes", async () => {
    const boxes = withTexts({ at: { x: 200, y: 300 }, text: "Note" }, { at: { x: 200, y: 500 }, text: "Other" });
    const [note, other] = textsIn(boxes);
    const initial = groupSelectedDocumentObjects(selectDocumentObjects(boxes, boxes.pages[0].id, [note!.id, other!.id]));
    const host = await mountSessionHost({ document: initial, platform });
    try {
      await selectAndDelete(host, note!);
      expect(host.document().pages[0].objects).toEqual([]);
      await host.historyStacks({ past: 1, future: 0 });

      await clickPlace(host);
      expect([note!.id, other!.id]).toContain(openBox(host).id);
      await clickAway(host);
      expect(host.document().pages[0].objects).toEqual([]);
      await host.historyStacks({ past: 1, future: 0 });

      await host.command("edit.undo");
      expect(host.document().pages[0].objects).toEqual(initial.pages[0].objects);
      expect(textsIn(host.document()).map(box => box.text).sort()).toEqual(["Note", "Other"]);
      expect(host.canUndo()).toBe(false);
      await host.command("edit.redo");
      expect(host.document().pages[0].objects).toEqual([]);
      expect(host.canRedo()).toBe(false);
    } finally { await host.dispose(); }
  });
});

// Decision 3: the box going into the document (its first typing) and out of it (emptied) never attaches a loose charge
// sign, kept loose as an opened file keeps it, to an atom; nor does recording the edit as it closes, or its Undo and Redo.
const SIGN_RISE = 22;

function ringOf(document: ChemDraftDocument): MoleculeObject {
  return document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
}

/** Benzene, a + sign 22 px above its top carbon tied to no atom (total charge 0), saved as a file keeps them. */
function looseSignFile(): { contents: string; moleculeId: string } {
  const withRing = insertNativeTemplateMolecule(createPhase4Document("Loose sign"), { x: 300, y: 300 }, "benzene");
  const top = ringOf(withRing).atoms.reduce((highest, atom) => atom.y < highest.y ? atom : highest);
  const placed = applyChargeToolAtPoint(withRing, 1, { x: 700, y: 80 });
  const plus = placed.pages[0].objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
  const center = { x: top.x, y: top.y - SIGN_RISE };
  const signed = applyPatches(placed, [{ op: "updateObject", objectId: plus.id, changes: {
    x: center.x - plus.width / 2, y: center.y - plus.height / 2, anchor: { kind: "point", point: center }, atomAssociation: undefined
  } }], { now: phase4Timestamp });
  return { contents: createNativeSavePayload(selectDocumentObjects(signed, signed.pages[0].id, [])).contents,
    moleculeId: ringOf(withRing).id };
}

/** Opens `contents` as a file through the window's open-by-hash route (the stored marks kept, as Open keeps them). */
async function openFile(host: SessionHost, platform: SessionPlatform, contents: string, until: (document: ChemDraftDocument) => boolean) {
  const displayName = `empty-text-${platform}.chemdraft`;
  const path = platform === "windows" ? `C:\\Users\\tester\\${displayName}` : `/Users/tester/${displayName}`;
  const params = new URLSearchParams({ openDocumentText: contents, path, displayName });
  window.history.replaceState(null, "", `/?agentBridge=1#${params.toString()}`);
  await act(async () => { window.dispatchEvent(new HashChangeEvent("hashchange")); });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (host.snapshot().file.path === path && until(host.document())) return;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  throw new Error(`Timed out opening ${displayName}`);
}

describe.each(SESSION_PLATFORMS)("the box going in and out of the document never changes chemistry (%s)", platform => {
  it("typed in, emptied, typed again and closed, then Undo and Redo: the sign stays loose and the ring uncharged", async () => {
    const file = looseSignFile();
    const host = await mountSessionHost({ document: createPhase4Document("Start"), platform });
    try {
      await openFile(host, platform, file.contents, document => document.pages[0].objects.some(object => object.id === file.moleculeId));
      const opened = host.document().pages[0].objects;
      const unchanged = (step: string) => {
        expect(host.document().pages[0].objects.filter(object => object.type !== "text"), step).toEqual(opened);
        expect(ringOf(host.document()).atoms.every(atom => atom.formalCharge === 0), step).toBe(true);
      };
      expect(opened.find((object): object is ElectronMarkObject => object.type === "electron-mark")).toMatchObject({
        markKind: "charge", charge: 1, anchor: { kind: "point" }
      });
      unchanged("opened");
      await clickPlace(host, { x: 120, y: 520 });
      unchanged("placed");
      await type(host, "Note");
      expect(onlyText(host).text).toBe("Note");
      unchanged("in the document");
      await type(host, "");
      expectUntouched(host, "");
      unchanged("out of the document");
      await type(host, "Note");
      await host.key("Escape");
      expect(onlyText(host).text).toBe("Note");
      unchanged("closed");
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
      unchanged("Undo");
      await host.command("edit.redo");
      expect(onlyText(host).text).toBe("Note");
      unchanged("Redo");
    } finally { await host.dispose(); }
  });

  it("each keystroke sent alone: N, o, everything deleted, click away leaves the ring uncharged and Undo unavailable", async () => {
    const file = looseSignFile();
    const host = await mountSessionHost({ document: createPhase4Document("Start"), platform });
    try {
      await openFile(host, platform, file.contents, document => document.pages[0].objects.some(object => object.id === file.moleculeId));
      const opened = host.document().pages[0].objects;
      const unchanged = (step: string) => {
        expect(host.document().pages[0].objects.filter(object => object.type !== "text"), step).toEqual(opened);
        expect(ringOf(host.document()).atoms.every(atom => atom.formalCharge === 0), step).toBe(true);
      };
      await clickPlace(host, { x: 120, y: 520 });
      for (const value of ["N", "No"]) {
        await type(host, value);
        unchanged(value);
      }
      await type(host, "N", "deleteContentBackward");
      await type(host, "", "deleteContentBackward");
      unchanged("deleted");
      await clickAway(host);
      expect(editor(host)).toBeNull();
      expect(texts(host)).toEqual([]);
      unchanged("clicked away");
      expect(host.canUndo()).toBe(false);
    } finally { await host.dispose(); }
  });

  it("each keystroke sent alone into a box already in the document keeps the stored sign loose", async () => {
    const file = looseSignFile();
    const host = await mountSessionHost({ document: createPhase4Document("Start"), platform });
    try {
      await openFile(host, platform, file.contents, document => document.pages[0].objects.some(object => object.id === file.moleculeId));
      await clickPlace(host, { x: 120, y: 520 });
      await type(host, "Note");
      await host.key("Escape");
      const opened = host.document().pages[0].objects.filter(object => object.type !== "text");
      await openExisting(host, onlyText(host));
      for (const value of ["Note1", "Note12", "Note123"]) {
        await type(host, value);
        expect(host.document().pages[0].objects.filter(object => object.type !== "text"), value).toEqual(opened);
      }
      await host.key("Escape");
      expect(onlyText(host).text).toBe("Note123");
      expect(host.document().pages[0].objects.filter(object => object.type !== "text")).toEqual(opened);
      expect(ringOf(host.document()).atoms.every(atom => atom.formalCharge === 0)).toBe(true);
    } finally { await host.dispose(); }
  });
});

// The commands and keys that act on the selection reach the new box while it is open (or nothing), never the objects that
// were selected before it was placed.
describe.each(SESSION_PLATFORMS)("an untouched new box open beside a selection leaves that selection alone (%s)", platform => {
  const COMMANDS = ["style.formulaText", "object.color.red", "text.color.red", "style.color", "tool.settings", "clipboard.cut",
    "clipboard.copy", "layout.duplicate", "layout.group", "layout.alignLeft", "layout.alignCenter", "layout.alignTop",
    "layout.bringToFront", "layout.flipHorizontal", "edit.selectAll"];
  const KEYS = ["Delete", "Backspace", "ArrowRight", "ArrowUp"];
  async function withSelectionAndBox() {
    const two = withTexts({ at: { x: 100, y: 100 }, text: "H2O" }, { at: { x: 100, y: 300 }, text: "CO2" });
    const ids = textsIn(two).map(box => box.id);
    const initial = selectDocumentObjects(two, two.pages[0].id, ids);
    const host = await mountSessionHost({ document: initial, platform });
    await clickPlace(host, { x: 400, y: 600 });
    expectUntouched(host);
    return { host, initial };
  }
  it.each(COMMANDS)("%s leaves the selected objects as they were", async commandId => {
    const { host, initial } = await withSelectionAndBox();
    // jsdom has no document.execCommand; record the calls and which element was focused when each was made.
    const calls: { args: unknown[]; focused: Element | null }[] = [];
    Object.defineProperty(document, "execCommand", { configurable: true, value: (...args: unknown[]) => {
      calls.push({ args, focused: document.activeElement });
      return true;
    } });
    try {
      captured.copied.length = 0;
      await host.command(commandId).catch(() => undefined);
      await host.flushFrames();
      if (commandId === "clipboard.cut" || commandId === "clipboard.copy") {
        // The command is handed to the open editor, not to the selected objects.
        expect(calls.map(call => call.args), commandId).toEqual([[commandId === "clipboard.cut" ? "cut" : "copy"]]);
        expect(calls[0]!.focused, commandId).toBe(editor(host));
      }
      const before = initial.pages[0].objects;
      const now = host.document().pages[0].objects.filter(object => object.type === "text" && object.text !== "Text");
      expect(now.map(box => box.id), commandId).toEqual(before.map(box => box.id));
      expect(now, commandId).toEqual(before);
      expect(captured.copied, commandId).toEqual([]);
    } finally {
      Reflect.deleteProperty(document, "execCommand");
      await host.dispose();
    }
  });
  it.each(KEYS)("the %s key leaves the selected objects as they were", async key => {
    const { host, initial } = await withSelectionAndBox();
    try {
      await host.key(key);
      await host.flushFrames();
      expect(host.document().pages[0].objects.filter(object => object.type === "text")).toEqual(initial.pages[0].objects);
    } finally { await host.dispose(); }
  });
});

async function registerPlugin(run: (context: PluginCommandContext) => Promise<unknown>) {
  const id = "org.chemdraft.emptyTextTest", command = "plugin.emptyTextTest.run";
  await act(async () => {
    captured.runtime!.registerPlugin({ id, name: "Empty text test", version: "0.1.0", apiVersion: "^0.1.14", entry: "test.js",
      permissions: ["document.read", "document.write"], contributes: { commands: [{ id: command, title: "Run" }] }
    }, { commandHandlers: { [command]: run } });
  });
  return async () => { await act(async () => { await captured.runtime!.host.invokeCommand(command); }); };
}

function caption(id: string): TextObject {
  return { id, type: "text", x: 500, y: 500, width: 100, height: 20, rotation: 0, style: {}, text: "Plugin caption", spans: [] };
}

describe.each(SESSION_PLATFORMS)("a plugin reads and writes while an untouched box is open (%s)", platform => {
  it("the plugin reads the document without the box; its write lands; the box stays open and goes in when typed in", async () => {
    const host = await mountSessionHost({ document: createPhase4Document("Plugin"), platform });
    try {
      const read: ChemDraftDocument[] = [];
      const invoke = await registerPlugin(async context => {
        const document = await context.documents.getActiveDocument();
        if (document) read.push(document);
        return context.documents.applyPatch!({ reason: "Insert caption", warnings: [], requiresUserApproval: true,
          patch: { op: "addObject", pageId: host.document().pages[0]!.id, object: caption("plugin_caption") } });
      });
      await clickPlace(host);
      const boxId = openBox(host).id;
      await invoke();
      expect(read).toHaveLength(1);
      expect(textsIn(read[0]!)).toEqual([]);
      expect(texts(host).map(box => box.id)).toEqual(["plugin_caption"]);
      // The write is an Undo step (the history is walked once the editor is closed, below).
      expect(host.canUndo()).toBe(true);
      expect(host.canRedo()).toBe(false);
      // The box is still open, untouched, beside the document the write changed.
      expect(editor(host)).not.toBeNull();
      expectUntouched(host);
      await type(host, "Note");
      expect(texts(host).map(box => [box.id, box.text])).toEqual([["plugin_caption", "Plugin caption"], [boxId, "Note"]]);
      await host.key("Escape");
      await host.historyStacks({ past: 2, future: 0 });
      await host.command("edit.undo");
      expect(texts(host).map(box => box.id)).toEqual(["plugin_caption"]);
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
    } finally { await host.dispose(); }
  });

  it("a write that takes the untouched box's id ends its edit: the box goes and the plugin's text stays", async () => {
    const host = await mountSessionHost({ document: createPhase4Document("Plugin id"), platform });
    try {
      let boxId = "";
      const invoke = await registerPlugin(async context => context.documents.applyPatch!({ reason: "Insert caption",
        warnings: [], requiresUserApproval: true,
        patch: { op: "addObject", pageId: host.document().pages[0]!.id, object: caption(boxId) } }));
      await clickPlace(host);
      boxId = openBox(host).id;
      await invoke();
      await host.flushFrames();
      expect(editor(host)).toBeNull();
      expect(onlyText(host)).toMatchObject({ id: boxId, text: "Plugin caption" });
      await host.historyStacks({ past: 1, future: 0 });
    } finally { await host.dispose(); }
  });
});

// Decision 8, in the browser build: Save downloads, Copy As copies and the plugin reads nothing of an untouched box, or of
// a box being edited that is empty. The desktop Save, autosave and quit flush are in MainWindow.saveMidEdit.dom.test.tsx.
describe.each(SESSION_PLATFORMS)("an untouched or emptied box is never written (%s)", platform => {
  it("Save and Copy As with an untouched new box open write the drawing without it, and the file stays clean", async () => {
    const host = await mountSessionHost({ document: withTexts({ at: { x: 200, y: 300 }, text: "Keep" }), platform });
    try {
      await clickPlace(host);
      expect(await savedTexts(host)).toEqual(["Keep"]);
      expect(editor(host)).not.toBeNull();
      expect(host.dirty()).toBe(false);
      captured.copied.length = 0;
      await host.command("clipboard.copyAs.cdxml");
      await host.flushFrames();
      expect(captured.copied).toHaveLength(1);
      expect(captured.copied[0]).toContain("Keep");
      expect(captured.copied[0]).not.toContain(">Text<");
      await host.key("Escape");
      expect(host.dirty()).toBe(false);
      await host.historyStacks({ past: 0, future: 0 });
    } finally { await host.dispose(); }
  });

  it("Save and Copy As with an older box emptied and still open write the drawing without it", async () => {
    const initial = withTexts({ at: { x: 200, y: 300 }, text: "Note" }, { at: { x: 200, y: 500 }, text: "Keep" });
    const host = await mountSessionHost({ document: initial, platform });
    try {
      await openExisting(host, textsIn(initial)[0]!);
      await type(host, "");
      expect(await savedTexts(host)).toEqual(["Keep"]);
      expect(host.dirty()).toBe(false);
      captured.copied.length = 0;
      await host.command("clipboard.copyAs.cdxml");
      await host.flushFrames();
      expect(captured.copied[0]).toContain("Keep");
      expect(captured.copied[0]).not.toContain("Note");
      // Its edit ends by removing it, as the file already has it: the file stays clean.
      await clickAway(host);
      expect(texts(host).map(box => box.text)).toEqual(["Keep"]);
      expect(host.dirty()).toBe(false);
    } finally { await host.dispose(); }
  });

  it("a blank tab stays pristine after a box left untouched: a file opened next replaces it", async () => {
    const file = looseSignFile();
    const host = await mountSessionHost({ document: createPhase4Document("Blank"), platform });
    try {
      const tabs = () => host.container.querySelectorAll('[role="tab"]').length;
      const before = tabs();
      await clickPlace(host);
      await clickAway(host);
      await openFile(host, platform, file.contents, document => document.pages[0].objects.some(object => object.id === file.moleculeId));
      expect(tabs()).toBe(before);
    } finally { await host.dispose(); }

    // Typed in, the box made the tab the user's: the file opens beside it.
    const typed = await mountSessionHost({ document: createPhase4Document("Blank"), platform });
    try {
      const tabs = () => typed.container.querySelectorAll('[role="tab"]').length;
      const before = tabs();
      await clickPlace(typed);
      await type(typed, "Note");
      await clickAway(typed);
      await openFile(typed, platform, file.contents, document => document.pages[0].objects.some(object => object.id === file.moleculeId));
      expect(tabs()).toBe(before + 1);
    } finally { await typed.dispose(); }
  });
});
