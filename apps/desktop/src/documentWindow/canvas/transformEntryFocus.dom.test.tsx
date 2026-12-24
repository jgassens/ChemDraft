// @vitest-environment jsdom
// What the rotate and stretch boxes do with focus and the selection of their first number. A box
// opens with its first field focused and its whole text selected, so typing replaces it: typing 150
// over a stretch of "100" must give 150, not 100150 (owner report: double-click a resize handle,
// type 150, Enter). That happens once per opening: typing, the linked second value, the Home button,
// a preview and React StrictMode's second run of the effect never select the text again or move the
// caret. Later claims leave the second field and other text fields alone.
//
// Typing here is what a person does: each key replaces the field's current selection (from
// selectionStart to selectionEnd). Setting the whole value at once would hide the bug.
//
// The clock is fake in every test. The box takes focus back with timers at 0, 16, 80 and 250 ms, and
// on a slow machine (a GitHub Windows runner) real timers can all run before a test's next line, so a
// test that pressed a button and then asserted that the button has focus saw the box's focus instead.
// With a fake clock a reclaim runs only when the test advances time (`settle`), on any machine.
import { act, createElement, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument } from "@chemdraft/chem-core";
import type { ObjectResizeInputState, RotationInputState } from "../types/gestureStateTypes";
import { ObjectResizeInputPopover, RotationInputPopover } from "./transformControls";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Kind = "stretch" | "rotate" | "tilt";
const startDocument = () => ({ id: "start" }) as unknown as ChemDraftDocument;
const stretchInput = (linkedAxes = false): ObjectResizeInputState => ({
  objectId: "m", targetLabel: "selected molecule", corner: "bottom-right", startDocument: startDocument(),
  draftXPercent: "100", draftYPercent: "100", homeXPercent: "100", homeYPercent: "100", ...(linkedAxes ? { linkedAxes } : {})
});
const rotateInput = (opening = "0"): RotationInputState => ({
  kind: "z", objectId: "m", targetLabel: "selected molecule", startDocument: startDocument(), draftZDegrees: opening, homeZDegrees: "0"
});

/** The parent's part: holds the entry and applies each change, the way the app does while it previews. */
function Entry({ kind, linkedAxes, opening, onKeep }: { kind: Kind; linkedAxes: boolean; opening?: string; onKeep: (input: unknown) => void }) {
  const [stretch, setStretch] = useState(() => stretchInput(linkedAxes));
  const [rotate, setRotate] = useState<RotationInputState>(() => kind === "tilt" ? {
    kind: "xy", objectId: "m", targetLabel: "selected molecule", startDocument: startDocument(),
    draftXDegrees: "0", draftYDegrees: "0", homeXDegrees: "0", homeYDegrees: "0"
  } : rotateInput(opening));
  const noop = () => undefined;
  return kind === "stretch"
    ? createElement(ObjectResizeInputPopover, {
      input: stretch, onKeep, onCancel: noop, onChange: setStretch,
      onHome: (input) => setStretch({ ...input, draftXPercent: input.homeXPercent, draftYPercent: input.homeYPercent })
    })
    : createElement(RotationInputPopover, {
      input: rotate, onKeep, onCancel: noop, onChange: setRotate,
      onHome: (input) => { if (input.kind === "z") setRotate({ ...input, draftZDegrees: input.homeZDegrees }); }
    });
}

describe("the number boxes select their first number on opening", () => {
  let container: HTMLDivElement;
  let root: Root | undefined;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

  beforeEach(() => {
    // Before anything mounts, so the timers the box sets when it opens are the fake ones.
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.append(container);
  });
  afterEach(async () => {
    try {
      const current = root;
      root = undefined;
      if (current) await act(async () => current.unmount());
      container.remove();
      vi.restoreAllMocks();
    } finally {
      vi.useRealTimers();
    }
  });

  const mount = async (kind: Kind, { strict = false, linkedAxes = false, opening }: { strict?: boolean; linkedAxes?: boolean; opening?: string } = {}) => {
    root = createRoot(container);
    const onKeep = vi.fn();
    const element = createElement(Entry, { kind, linkedAxes, opening, onKeep });
    await act(async () => root!.render(strict ? createElement(StrictMode, null, element) : element));
    return onKeep;
  };
  const field = (label: string) => container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const first = (kind: Kind) => field(kind === "stretch" ? "X stretch percent" : kind === "tilt" ? "X rotation degrees" : "Z rotation degrees");
  const selection = (input: HTMLInputElement) => [input.selectionStart, input.selectionEnd];
  /** Advances the fake clock so the box's reclaim timers (the last at 250 ms) all run, and no earlier than the test says. */
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });

  /** One key into whatever has focus: replaces its current selection, then the caret sits after it. */
  async function typeKey(character: string) {
    const target = document.activeElement as HTMLInputElement;
    await act(async () => {
      const down = new KeyboardEvent("keydown", { key: character, bubbles: true, cancelable: true });
      target.dispatchEvent(down);
      if (!down.defaultPrevented) {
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

  it.each(["rotate", "tilt", "stretch"] as const)("places the %s box before taking focus from a text field without scrolling", async kind => {
    container.className = "canvas-region";
    Object.defineProperties(container, { clientWidth: { value: 600 }, clientHeight: { value: 400 } });
    // The box starts outside the drawing area. Placement must move it before the first focus.
    vi.spyOn(HTMLFormElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 720, 120, 30));
    const other = document.createElement("input");
    container.before(other);
    other.focus();
    const focus = HTMLInputElement.prototype.focus;
    const calls: unknown[] = [];
    vi.spyOn(HTMLInputElement.prototype, "focus").mockImplementation(function (this: HTMLInputElement, options) {
      calls.push({ options, placement: this.form?.dataset.entryPlacement });
      focus.call(this, options);
    });
    try {
      await mount(kind);
      expect(document.activeElement).toBe(first(kind));
      expect(selection(first(kind))).toEqual([0, first(kind).value.length]);
      await act(async () => first(kind).blur());
      await settle();
      expect(document.activeElement).toBe(first(kind));
      expect(calls.length).toBeGreaterThanOrEqual(2);
      for (const call of calls) expect(call).toMatchObject({ options: { preventScroll: true }, placement: expect.any(String) });
    } finally {
      other.remove();
    }
  });

  describe.each(["stretch", "rotate"] as const)("%s box", (kind) => {
    it("opens with focus in the first field and its whole text selected", async () => {
      await mount(kind);
      const input = first(kind);
      expect(document.activeElement).toBe(input);
      expect(selection(input)).toEqual([0, input.value.length]);
      expect(input.value.length).toBeGreaterThan(0);
    });

    it("takes focus back from the handle that was pressed, and selects the text", async () => {
      const handle = document.createElement("button");
      container.before(handle);
      await mount(kind);
      // Chromium focuses the pressed button, which can happen just after the entry mounts.
      await act(async () => handle.focus());
      // The clock is fake: none of the box's reclaim timers has run, so the button still has focus.
      expect(document.activeElement).toBe(handle);
      await settle();
      expect(document.activeElement).toBe(first(kind));
      expect(selection(first(kind))).toEqual([0, first(kind).value.length]);
      handle.remove();
    });

    it("never takes focus from another text field the person moved to", async () => {
      const other = document.createElement("input");
      other.type = "text";
      other.value = "unrelated";
      container.before(other);
      await mount(kind);
      await act(async () => { other.focus(); other.setSelectionRange(3, 3); });
      expect(document.activeElement).toBe(other); // no reclaim timer has run yet, so this is the person's move
      await settle();
      expect(document.activeElement).toBe(other);
      expect(selection(other)).toEqual([3, 3]);
      other.remove();
    });

    it.each([false, true])("selects once; the first typed digit and everything after leave the caret alone (StrictMode: %s)", async (strict) => {
      const select = vi.spyOn(HTMLInputElement.prototype, "select");
      await mount(kind, { strict });
      expect(select).toHaveBeenCalledTimes(1);
      const input = first(kind);
      await typeKey("1");
      expect(input.value).toBe("1");
      expect(selection(input)).toEqual([1, 1]);
      await settle();
      await typeKey("2");
      await settle();
      expect(input.value).toBe("12");
      expect(selection(input)).toEqual([2, 2]);
      expect(document.activeElement).toBe(input);
      expect(select).toHaveBeenCalledTimes(1);
    });

    it("a caret the person placed in the middle stays there through typing", async () => {
      const select = vi.spyOn(HTMLInputElement.prototype, "select");
      await mount(kind);
      const input = first(kind);
      await typeKeys("123");
      await act(async () => input.setSelectionRange(1, 1));
      await typeKey("9");
      expect(input.value).toBe("1923");
      expect(selection(input)).toEqual([2, 2]);
      await settle();
      expect(selection(input)).toEqual([2, 2]);
      expect(select).toHaveBeenCalledTimes(1);
    });

    it("the Home button does not select the text or take focus", async () => {
      const select = vi.spyOn(HTMLInputElement.prototype, "select");
      await mount(kind);
      await typeKey("7");
      await act(async () => {
        container.querySelector<HTMLButtonElement>("button.object-rotation-input-action, button.object-scale-input-action")!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await settle();
      expect(first(kind).value).toBe(kind === "stretch" ? "100" : "0");
      expect(document.activeElement).toBe(first(kind));
      expect(select).toHaveBeenCalledTimes(1);
    });

    it("a reclaim after the text was edited puts focus back without selecting it again", async () => {
      const handle = document.createElement("button");
      container.before(handle);
      await mount(kind);
      await typeKeys("45");
      const input = first(kind);
      await act(async () => handle.focus());
      expect(document.activeElement).toBe(handle); // no reclaim timer has run yet
      // The edited value is the person's: whatever the reclaim does, it must not select it.
      await settle();
      expect(document.activeElement).toBe(input); // the focus really came back
      expect(input.value).toBe("45");
      expect(selection(input)).toEqual([2, 2]);
      handle.remove();
    });
  });

  // "Edited" is an input event, not a different value: a first key that equals the opening value (a 4 over a
  // selected 4) or a paste of it leaves the value as it was, and a reclaim that then compared values would
  // select it again, so that the next key replaced it.
  describe("a first entry that equals the opening value is still an edit", () => {
    async function paste(input: HTMLInputElement, text: string) {
      await act(async () => {
        setValue.call(input, text);
        input.setSelectionRange(text.length, text.length);
        input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: text }));
      });
    }

    it("the rotate box opened at 4: typing 4 then (after the handle took focus) 5 gives 45, not 5", async () => {
      const select = vi.spyOn(HTMLInputElement.prototype, "select");
      const handle = document.createElement("button");
      container.before(handle);
      await mount("rotate", { opening: "4" });
      const input = first("rotate");
      expect(selection(input)).toEqual([0, 1]);
      await typeKey("4"); // replaces the selected 4 with a 4: the value is the opening value again
      expect(input.value).toBe("4");
      await act(async () => handle.focus()); // the pressed handle takes focus after the entry mounted
      expect(document.activeElement).toBe(handle);
      select.mockClear();
      await settle();
      expect(document.activeElement).toBe(input); // the focus really came back
      expect(select).not.toHaveBeenCalled();
      expect(selection(input)).toEqual([1, 1]); // ... with the caret after the 4, nothing selected
      await typeKey("5");
      expect(input.value).toBe("45");
      handle.remove();
    });

    it("the stretch box opened at 100: pasting 100 then typing 5 gives 1005, not 5", async () => {
      const select = vi.spyOn(HTMLInputElement.prototype, "select");
      const handle = document.createElement("button");
      container.before(handle);
      await mount("stretch");
      const input = first("stretch");
      await paste(input, "100");
      expect(input.value).toBe("100");
      await act(async () => handle.focus());
      expect(document.activeElement).toBe(handle);
      select.mockClear();
      await settle();
      expect(document.activeElement).toBe(input); // the focus really came back
      expect(select).not.toHaveBeenCalled();
      expect(selection(input)).toEqual([3, 3]);
      await typeKey("5");
      expect(input.value).toBe("1005");
      handle.remove();
    });

    it("an input event in the other field does not count for the first one", async () => {
      const handle = document.createElement("button");
      container.before(handle);
      await mount("stretch");
      await tabTo(field("Y stretch percent"));
      await typeKeys("150");
      await act(async () => handle.focus());
      expect(document.activeElement).toBe(handle); // no reclaim timer has run yet
      await settle();
      // Nothing was typed into X: the reclaim is the opening's, and selects its text again.
      expect(document.activeElement).toBe(field("X stretch percent"));
      expect(selection(field("X stretch percent"))).toEqual([0, 3]);
      handle.remove();
    });
  });

  describe("stretch box", () => {
    it("typing 150 the way a person does into the opened box gives 150, not 100150", async () => {
      await mount("stretch");
      await typeKeys("150");
      expect(field("X stretch percent").value).toBe("150");
      expect(field("Y stretch percent").value).toBe("100");
    });

    it("Enter keeps the typed entry once", async () => {
      const onKeep = await mount("stretch");
      await typeKeys("150");
      await act(async () => {
        field("X stretch percent").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      expect(onKeep).toHaveBeenCalledTimes(1);
      expect(onKeep.mock.calls[0]![0]).toMatchObject({ draftXPercent: "150" });
    });

    it("a picture's linked Y value follows without the text of either field being selected again", async () => {
      const select = vi.spyOn(HTMLInputElement.prototype, "select");
      await mount("stretch", { linkedAxes: true });
      await typeKeys("15");
      expect(field("X stretch percent").value).toBe("15");
      expect(field("Y stretch percent").value).toBe("15");
      expect(selection(field("X stretch percent"))).toEqual([2, 2]);
      await settle();
      expect(document.activeElement).toBe(field("X stretch percent"));
      expect(selection(field("X stretch percent"))).toEqual([2, 2]);
      expect(select).toHaveBeenCalledTimes(1);
    });

    it("the Y field keeps focus and its own selection; typing there replaces only Y", async () => {
      const select = vi.spyOn(HTMLInputElement.prototype, "select");
      await mount("stretch");
      await typeKeys("150");
      await tabTo(field("Y stretch percent"));
      select.mockClear();
      await settle();
      expect(document.activeElement).toBe(field("Y stretch percent"));
      expect(selection(field("Y stretch percent"))).toEqual([0, 3]);
      expect(select).not.toHaveBeenCalled();
      await typeKeys("150");
      expect(field("X stretch percent").value).toBe("150");
      expect(field("Y stretch percent").value).toBe("150");
      expect(selection(field("X stretch percent"))).toEqual([3, 3]);
      expect(select).not.toHaveBeenCalled();
    });
  });

  describe("rotate box", () => {
    it("typing 45 the way a person does into the opened box gives 45, not 045", async () => {
      await mount("rotate");
      await typeKeys("45");
      expect(field("Z rotation degrees").value).toBe("45");
    });
  });
});
