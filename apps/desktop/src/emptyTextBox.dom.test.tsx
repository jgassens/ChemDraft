// @vitest-environment jsdom
// empty-text-box: a text box whose edit ends without text removes itself.
//   1. A new box (a click, or a drag-out, with the Text tool) in which the user never typed is removed however its edit
//      ends (a click elsewhere, Escape, another tool, editing another box, a tab switch), also when the user only
//      clicked in the placeholder or moved the caret. Typing the word "Text" keeps it: the test is "never typed", not
//      the placeholder's wording.
//   2. Any box, new or old, whose text is empty or white space when its edit ends is removed.
//   3. A new box removed leaves no trace: no Undo or Redo entry, earlier entries untouched, the file not marked
//      changed; other changes made while it was open keep their Undo steps, none showing the box. A grouped box goes alone. An old box that was emptied goes as ONE Undo entry that brings it back as it was; Redo removes it.
//   4. The box stays while its edit goes on: a style chosen in a palette (the window blurs, it does not end the edit)
//      leaves it open to type in, in that style.
//   5. Only the box whose edit just ended is touched: other empty text objects, and a reaction condition text, stay.
//      The box is found in the history only from its own placement on: ids are reused, so an older box of the same id that was
//      deleted keeps its Undo entries (it comes back with its text, also from inside a group, also when another change was
//      recorded while the new box was open).
//   6. A lone element symbol still becomes an atom; Escape keeps typed text as text.
// Real pointer, key and input events through the mounted main window (sessionDrivers), on every platform.
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { applyPatches, type ChemDraftDocument, type TextObject } from "@chemdraft/chem-core";
import { phase4Timestamp } from "@chemdraft/document-workflow-core";
import { activateDocumentTabCommandId } from "./commands";
import {
  createPhase4Document, groupSelectedDocumentObjects, insertNativeArtGraphicObject, insertNativeTextObject, selectDocumentObjects
} from "./documentWorkflow";
import { mountSessionHost, SESSION_PLATFORMS, type SessionHost, type SessionPoint } from "./testSupport/sessionDrivers";

const MOUSE = 1;
const SIZE_24 = "text.size.24";
const SIZE_24_PX = 32;
const PLACE_AT = { x: 140, y: 160 };
const AWAY = { x: 60, y: 900 };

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

function setValue(textarea: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
}

async function type(host: SessionHost, value: string) {
  const textarea = editor(host);
  if (!textarea) throw new Error("Expected the text editor.");
  await act(async () => {
    setValue(textarea, value);
    textarea.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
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
  expect(onlyText(host).style.textBoxSizingMode).toBe("fixed-width");
}

async function clickAway(host: SessionHost) {
  await host.pointer(host.page(), "pointerdown", AWAY, MOUSE);
  await host.pointerToOwner("pointerup", AWAY, MOUSE);
  await host.flushFrames();
}

/** Opens an existing box's editor with the Text tool, as a press on its painted glyphs does. */
async function openBox(host: SessionHost, box: TextObject) {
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

/** The box with its text replaced, as an opened file can hold an empty one. */
function withBoxText(document: ChemDraftDocument, boxId: string, text: string): ChemDraftDocument {
  return applyPatches(document, [{ op: "updateObject", objectId: boxId, changes: { text } }], { now: phase4Timestamp });
}

/** Nothing of a removed new box is left: no box, no Undo or Redo entry, the file as unchanged as it was. */
async function expectNoTrace(host: SessionHost, initial: ChemDraftDocument) {
  expect(host.document().pages[0].objects).toEqual(initial.pages[0].objects);
  expect(host.canUndo()).toBe(false);
  expect(host.canRedo()).toBe(false);
  expect(host.dirty()).toBe(false);
  await host.historyStacks({ past: 0, future: 0 });
}

describe.each(SESSION_PLATFORMS)("a new text box that is left untouched removes itself (%s)", platform => {
  const blank = () => createPhase4Document("Untouched box");
  const mount = (document: ChemDraftDocument = blank()) => mountSessionHost({ document, platform });

  it.each(ENDINGS)("placed by a click, it is gone when its edit ends by %s, with no trace", async ending => {
    const initial = blank();
    const host = await mount(initial);
    try {
      await clickPlace(host);
      expect(onlyText(host).text).toBe("Text");
      await endEdit(host, ending);
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it.each(ENDINGS)("dragged out, it is gone when its edit ends by %s, with no trace", async ending => {
    const initial = blank();
    const host = await mount(initial);
    try {
      await dragPlace(host, { x: 100, y: 120 }, { x: 484, y: 160 });
      await endEdit(host, ending);
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it("is gone when another box's edit starts (a double-click on it), and that box opens", async () => {
    const initial = withTexts({ at: { x: 200, y: 400 }, text: "Note" });
    const host = await mount(initial);
    try {
      await clickPlace(host);
      expect(texts(host)).toHaveLength(2);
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
      expect(onlyText(host).text).toBe("Text");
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
      await endEdit(host, ending);
      expect(onlyText(host).text).toBe("Text");
      await host.historyStacks({ past: 1, future: 0 });
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
      await host.command("edit.redo");
      expect(onlyText(host).text).toBe("Text");
    } finally { await host.dispose(); }
  });

  it("typing over the placeholder with the same word is typing too", async () => {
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
      await host.key("Escape");
      expect(onlyText(host).text).toBe("Text");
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
    } finally { await atom.dispose(); }
  });
});

describe.each(SESSION_PLATFORMS)("a text box emptied by the user removes itself (%s)", platform => {
  const mount = (document: ChemDraftDocument) => mountSessionHost({ document, platform });

  it.each(["", "   ", " \n\t "])("a new box typed into and left as %j is gone, with no trace", async value => {
    const initial = createPhase4Document("Emptied new box");
    const host = await mount(initial);
    try {
      await clickPlace(host);
      await type(host, "abc");
      await type(host, value);
      await host.key("Escape");
      expect(editor(host)).toBeNull();
      await expectNoTrace(host, initial);
    } finally { await host.dispose(); }
  });

  it.each(ENDINGS)("an old box emptied is gone when its edit ends by %s, as one Undo entry", async ending => {
    const initial = withTexts({ at: { x: 200, y: 300 }, text: "Note" });
    const original = textsIn(initial)[0]!;
    const host = await mount(initial);
    try {
      await openBox(host, original);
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

  it("an old box left with only white space is gone, as one Undo entry", async () => {
    const initial = withTexts({ at: { x: 200, y: 300 }, text: "Note" });
    const original = textsIn(initial)[0]!;
    const host = await mount(initial);
    try {
      await openBox(host, original);
      await type(host, "  \n ");
      await clickAway(host);
      expect(texts(host)).toEqual([]);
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
      await openBox(host, original);
      await clickAway(host);
      expect(onlyText(host).text).toBe("Note");
      await host.historyStacks({ past: 0, future: 0 });
      expect(host.dirty()).toBe(false);
      await openBox(host, original);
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
      expect(texts(host)).toHaveLength(2);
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
      await openBox(host, original);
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

describe.each(SESSION_PLATFORMS)("a box stays while its edit goes on (%s)", platform => {
  const mount = () => mountSessionHost({ document: createPhase4Document("Style first"), platform });

  it("a style chosen while the box is untouched keeps it, and typing then takes the style", async () => {
    const host = await mount();
    try {
      await clickPlace(host);
      // A chooser or palette window takes the focus: the editor blurs, and that does not end the edit.
      const focus = vi.spyOn(window.document, "hasFocus").mockReturnValue(false);
      try {
        await act(async () => { editor(host)!.blur(); });
        await host.command(SIZE_24);
      } finally { focus.mockRestore(); }
      await host.flushFrames();
      expect(editor(host)).not.toBeNull();
      // The placeholder is selected, so the size is the selection's (its run), and typing over it keeps it.
      expect(onlyText(host)).toMatchObject({ text: "Text", spans: [{ style: { fontSizePx: SIZE_24_PX } }] });
      await act(async () => { editor(host)!.focus(); });
      await type(host, "Hello");
      expect(onlyText(host)).toMatchObject({ text: "Hello", spans: [{ text: "Hello", style: { fontSizePx: SIZE_24_PX } }] });
      await host.key("Escape");
      expect(onlyText(host)).toMatchObject({ text: "Hello", spans: [{ text: "Hello", style: { fontSizePx: SIZE_24_PX } }] });
    } finally { await host.dispose(); }
  });

  it("a style chosen on an emptied box keeps it, and typing then takes the style", async () => {
    const host = await mount();
    try {
      await clickPlace(host);
      await type(host, "");
      await host.command(SIZE_24);
      expect(editor(host)).not.toBeNull();
      expect(onlyText(host)).toMatchObject({ text: "", style: { fontSizePx: SIZE_24_PX } });
      await type(host, "Hi");
      await host.key("Escape");
      expect(onlyText(host)).toMatchObject({ text: "Hi", style: { fontSizePx: SIZE_24_PX } });
    } finally { await host.dispose(); }
  });

  it("a styled box never typed in still goes when its edit ends, with no trace", async () => {
    const initial = createPhase4Document("Style first");
    const host = await mount();
    try {
      await clickPlace(host);
      await host.command(SIZE_24);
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
      await openBox(host, before.find(box => box.text === "Keep")!);
      await type(host, "");
      await clickAway(host);
      expect(texts(host).map(box => box.id).sort()).toEqual(before.filter(box => box.text !== "Keep").map(box => box.id).sort());
      expect(texts(host).map(box => box.text).sort()).toEqual(["", "", "  "]);
      expect(texts(host).some(box => box.arrowAttachment)).toBe(true);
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
      await openBox(host, note!);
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

describe.each(SESSION_PLATFORMS)("other changes made while a new untouched box was open keep their Undo steps (%s)", platform => {
  const PORTRAIT = "page.setOrientation.portrait";
  const LANDSCAPE = "page.setOrientation.landscape";
  const hasBox = (document: ChemDraftDocument) => textsIn(document).length > 0;

  it("page to landscape and back to portrait: two Undo steps, neither showing the box", async () => {
    const host = await mountSessionHost({ document: createPhase4Document("Orientation"), platform });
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

  it("page to landscape, then leaving the box: one Undo step, not showing the box", async () => {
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

  it("Redo entries there when the box was placed come back when nothing else was recorded", async () => {
    const host = await mountSessionHost({ document: createPhase4Document("Redo"), platform });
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

  it("Redo stays empty when something else was recorded while the box was open", async () => {
    const host = await mountSessionHost({ document: createPhase4Document("Redo"), platform });
    try {
      await host.command(LANDSCAPE);
      await host.command("edit.undo");
      await clickPlace(host);
      await host.command(LANDSCAPE);
      await clickAway(host);
      await host.historyStacks({ past: 1, future: 0 });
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
        expect(onlyText(host).text).toBe("Text");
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
  const LANDSCAPE = "page.setOrientation.landscape";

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
      expect(onlyText(host).id).toBe(hello.id);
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
      expect([note!.id, other!.id]).toContain(onlyText(host).id);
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

  it("another change was recorded while the new box was open: it keeps its step, and Hello still comes back", async () => {
    const host = await mountSessionHost({ document: createPhase4Document("Reused id"), platform });
    try {
      await clickPlace(host);
      await type(host, "Hello");
      await clickAway(host);
      const hello = onlyText(host);
      await selectAndDelete(host, hello);
      const portrait = host.document().pages[0].layout;

      await clickPlace(host);
      expect(onlyText(host).id).toBe(hello.id);
      await host.command(LANDSCAPE);
      await clickAway(host);
      expect(texts(host)).toEqual([]);
      const landscape = host.document().pages[0].layout;
      expect(landscape).not.toEqual(portrait);

      const { past } = await host.historyStacks({ past: 3, future: 0 });
      expect(past.map(textsIn).map(boxes => boxes.map(box => box.text))).toEqual([[], ["Hello"], []]);
      await host.command("edit.undo");
      expect(texts(host)).toEqual([]);
      expect(host.document().pages[0].layout).toEqual(portrait);
      await host.command("edit.undo");
      expect(onlyText(host)).toMatchObject({ id: hello.id, text: "Hello" });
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
