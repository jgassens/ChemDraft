// @vitest-environment jsdom
// The order of palette values and presses in the document window, without React: what waits, when it is applied, and
// what throws it away. Pointer events are dispatched on elements with the document window's own class names.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPaletteCommitHold, LATE_COMMIT_MS, paletteTargetsExist, samePaletteTargets, TAP_CLICK_WAIT_MS, type PaletteCommit
} from "./paletteCommitHold";
import { createNativeSingleBondMolecule, createPhase4Document } from "./documentWorkflow";
import { applyPatches } from "@chemdraft/chem-core";
import type { MoleculeInspectorTargets } from "./moleculeInspectorModel";

const targets: MoleculeInspectorTargets = {
  moleculeObjectIds: ["a"], ringTargets: [], atomTargets: [], bondTargets: [], atomLabelTargets: [], context: "molecule"
};

describe("palette values and presses in the document window", () => {
  let applied: string[];
  let active: string;
  let refuses: boolean;
  let questionOpen: boolean;
  let uninstall: () => void;
  let hold: ReturnType<typeof createPaletteCommitHold>;
  const apply = vi.fn((commit: PaletteCommit) => { applied.push(commit.commandId); });
  const place = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  function pointer(type: string, selector: string, init: PointerEventInit = {}) {
    place(selector).dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, pointerType: "mouse",
      button: 0, buttons: type === "pointerdown" || type === "pointermove" ? 1 : 0, ...init }));
  }
  const click = (selector: string) => place(selector).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const send = (commandId: string, extra: Partial<PaletteCommit> = {}) =>
    hold.commit({ commandId, documentKey: "one", targets, ...extra });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    applied = []; active = "one"; refuses = false; questionOpen = false;
    apply.mockReset().mockImplementation((commit) => { applied.push(commit.commandId); });
    document.body.innerHTML = `<div class="document-tab-strip"><button id="tab"></button></div>
      <section class="canvas-region"><div id="page"></div></section><aside id="palette"></aside>`;
    hold = createPaletteCommitHold({ activeDocumentKey: () => active, apply, refusesWrites: () => refuses, closeQuestionOpen: () => questionOpen });
    uninstall = hold.install();
  });
  afterEach(() => { uninstall(); vi.useRealTimers(); document.body.innerHTML = ""; });

  it("applies a value at once when nothing is pressed, or the press is elsewhere or not the primary button", () => {
    send("free");
    pointer("pointerdown", "#palette");
    send("palette press");
    pointer("pointerup", "#palette");
    pointer("pointerdown", "#page", { button: 2, buttons: 2 });
    send("right button");
    pointer("pointerdown", "#tab", { isPrimary: false, pointerId: 7 });
    send("second finger");
    expect(applied).toEqual(["free", "palette press", "right button", "second finger"]);
  });

  it.each(["#page", "#tab"])("holds values, in order, from the press on %s until its release and click have run", (at) => {
    const seen: string[][] = [];
    pointer("pointerdown", at);
    send("first");
    send("second");
    place(at).addEventListener("pointerup", () => seen.push([...applied]));
    place(at).addEventListener("click", () => seen.push([...applied]));
    pointer("pointermove", at);
    pointer("pointerup", at);
    click(at);
    expect(seen, "neither handler saw a value applied").toEqual([[], []]);
    vi.advanceTimersByTime(0);
    expect(applied).toEqual(["first", "second"]);
    expect(apply.mock.calls[0]![0]).toEqual({ commandId: "first", documentKey: "one", targets });
    vi.runAllTimers();
    expect(applied, "applied once").toHaveLength(2);
  });

  it("holds a value without targets on the tab strip, but not on the canvas, whose release may clear the selection", () => {
    pointer("pointerdown", "#page");
    send("color", { targets: undefined });
    expect(applied).toEqual(["color"]);
    pointer("pointerup", "#page");
    vi.runAllTimers();
    pointer("pointerdown", "#tab");
    send("later color", { targets: undefined });
    expect(applied).toEqual(["color"]);
    pointer("pointerup", "#tab");
    vi.runAllTimers();
    expect(applied).toEqual(["color", "later color"]);
  });

  it.each([
    ["pointercancel", () => pointer("pointercancel", "#page")],
    ["the window losing focus", () => window.dispatchEvent(new Event("blur"))],
    ["a move with no button down", () => pointer("pointermove", "#page", { buttons: 0 })],
    ["the next press", () => pointer("pointerdown", "#page")]
  ])("a lost release does not keep a value: %s ends the hold", (_name, end) => {
    pointer("pointerdown", "#page");
    send("30");
    vi.advanceTimersByTime(10_000);
    expect(applied, "still pressed").toEqual([]);
    end();
    vi.advanceTimersByTime(0);
    expect(applied).toEqual(["30"]);
    vi.runAllTimers();
    expect(applied).toHaveLength(1);
  });

  it("another pointer's release, and an element inside the window losing focus, do not end the hold", () => {
    pointer("pointerdown", "#page");
    send("30");
    pointer("pointerup", "#page", { pointerId: 2 });
    pointer("pointermove", "#page", { pointerId: 2, buttons: 0 });
    place("#tab").dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(1000);
    expect(applied).toEqual([]);
    pointer("pointerup", "#page");
    vi.advanceTimersByTime(0);
    expect(applied).toEqual(["30"]);
  });

  it("waits for the click of a tap, which comes later than its release", () => {
    pointer("pointerdown", "#tab", { pointerType: "touch" });
    send("30");
    pointer("pointerup", "#tab", { pointerType: "touch" });
    vi.advanceTimersByTime(300);
    expect(applied).toEqual([]);
    hold.leaveDocument(); // The late click opens another tab.
    click("#tab");
    vi.runAllTimers();
    expect(applied).toEqual([]);
    pointer("pointerdown", "#tab", { pointerType: "touch" });
    active = "two";
    send("40", { documentKey: "two" });
    pointer("pointerup", "#tab", { pointerType: "touch" });
    vi.advanceTimersByTime(TAP_CLICK_WAIT_MS);
    expect(applied, "a tap that never clicks applies the value").toEqual(["40"]);
  });

  it("a click that leaves the document throws away what waits and what still arrives for it", () => {
    pointer("pointerdown", "#tab");
    send("waiting");
    pointer("pointerup", "#tab");
    hold.leaveDocument();
    send("late, the tab still in front");
    send("late, naming no document", { documentKey: undefined });
    vi.advanceTimersByTime(0);
    active = "two";
    send("late, the other tab in front");
    vi.runAllTimers();
    expect(applied).toEqual([]);
    send("typed in the new tab", { documentKey: "two" });
    expect(applied).toEqual(["typed in the new tab"]);
  });

  it("keeps dropping while the save question is open; after Cancel a new number is applied", () => {
    hold.leaveDocument();
    questionOpen = true;
    vi.advanceTimersByTime(LATE_COMMIT_MS * 20);
    send("late");
    expect(applied).toEqual([]);
    questionOpen = false;
    send("typed after Cancel");
    expect(applied).toEqual(["typed after Cancel"]);
  });

  it("drops what waits when another document came to the front in another way", () => {
    pointer("pointerdown", "#page");
    send("30");
    send("no document named", { documentKey: undefined });
    active = "two";
    pointer("pointerup", "#page");
    vi.runAllTimers();
    expect(applied).toEqual([]);
  });

  it("does not lose a value to a placement press whose release was lost", () => {
    pointer("pointerdown", "#page");
    send("30");
    refuses = true;
    window.dispatchEvent(new Event("blur"));
    vi.runAllTimers();
    send("40");
    expect(applied, "a refused write would lose it").toEqual([]);
    refuses = false;
    pointer("pointerup", "#page");
    vi.runAllTimers();
    expect(applied).toEqual(["30", "40"]);
  });

  it("a value that fails does not take the next one with it", () => {
    apply.mockImplementationOnce(() => { throw new Error("refused"); });
    pointer("pointerdown", "#page");
    send("fails");
    send("next");
    pointer("pointerup", "#page");
    expect(() => vi.advanceTimersByTime(0)).toThrow("refused");
    vi.runAllTimers();
    expect(applied).toEqual(["next"]);
  });

  // A toolbar drawn in this window. jsdom never moves the focus on a pointerdown, and neither does a browser when the
  // canvas prevents the default action of the press, so only the code under test can end the edit here.
  describe("a number box in this window", () => {
    const box = (draft = "true") => {
      place("#palette").innerHTML = `<input id="box" type="number" data-palette-number-draft="${draft}">`;
      const input = place("#box");
      input.addEventListener("blur", () => send("typed"));
      input.focus();
      return input;
    };

    it.each(["#page", "#tab"])("sends its typed number when a press on %s begins, and the number waits for the release", (at) => {
      const input = box();
      pointer("pointerdown", at);
      expect(document.activeElement).not.toBe(input);
      vi.advanceTimersByTime(1000);
      expect(applied, "still pressed").toEqual([]);
      pointer("pointerup", at);
      click(at);
      vi.runAllTimers();
      expect(applied).toEqual(["typed"]);
    });

    it("loses its typed number with the tab that the click leaves", () => {
      box();
      pointer("pointerdown", "#tab");
      pointer("pointerup", "#tab");
      hold.leaveDocument();
      vi.runAllTimers();
      expect(document.activeElement).toBe(document.body);
      expect(applied).toEqual([]);
    });

    it.each<[string, string, PointerEventInit]>([
      ["in the palette itself", "#palette", {}], ["with the right button", "#page", { button: 2, buttons: 2 }],
      ["of a second finger", "#page", { isPrimary: false, pointerId: 7 }]
    ])("keeps the focus on a press %s", (_name, at, init) => {
      const input = box();
      pointer("pointerdown", at, init);
      expect(document.activeElement).toBe(input);
      expect(applied).toEqual([]);
    });

    it("keeps the focus on another pointer's press while one is held, which the canvas refuses", () => {
      pointer("pointerdown", "#page");
      const input = box();
      pointer("pointerdown", "#page", { pointerId: 2, pointerType: "touch" });
      expect(document.activeElement).toBe(input);
      pointer("pointerup", "#page", { pointerId: 2, pointerType: "touch" });
      vi.runAllTimers();
      expect(applied).toEqual([]);
      pointer("pointerdown", "#page");
      pointer("pointerup", "#page");
      vi.runAllTimers();
      expect(applied, "the next press sends it").toEqual(["typed"]);
    });

    it("keeps the focus when nothing is typed in it", () => {
      const input = box("false");
      pointer("pointerdown", "#page");
      expect(document.activeElement).toBe(input);
    });
  });

  it.each([
    ["a text box in the drawing", "#page", "<textarea></textarea>"],
    ["a table cell", "#page", `<div data-table-cell-editor><textarea></textarea></div>`],
    ["a number box of a dialog", "#palette", `<div role="dialog"><input type="number"></div>`],
    ["a text field of a palette", "#palette", `<input type="text">`]
  ])("a press on the page or the tab strip does not take the focus from %s", (_name, at, html) => {
    place(at).innerHTML = html;
    // Another box has a typed number, but it is not the focused element.
    place("#palette").insertAdjacentHTML("beforeend", `<input type="number" data-palette-number-draft="true">`);
    const field = place(at).querySelector<HTMLElement>("textarea, input")!;
    field.focus();
    for (const pressed of ["#page", "#tab"]) {
      pointer("pointerdown", pressed);
      pointer("pointerup", pressed);
      vi.runAllTimers();
      expect(document.activeElement).toBe(field);
    }
  });

  it("stops watching and drops what waits when the window closes", () => {
    pointer("pointerdown", "#page");
    send("30");
    pointer("pointerup", "#page");
    uninstall();
    vi.runAllTimers();
    expect(applied).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    pointer("pointerdown", "#tab");
    send("after");
    expect(applied, "no press is watched any more").toEqual(["after"]);
  });
});

describe("what a number was typed for", () => {
  it("is the same for two copies of one selection", () => {
    expect(samePaletteTargets(targets, structuredClone(targets))).toBe(true);
    expect(samePaletteTargets(targets, { ...targets, moleculeObjectIds: ["b"] })).toBe(false);
    expect(samePaletteTargets(targets, undefined)).toBe(false);
    expect(samePaletteTargets(undefined, undefined)).toBe(true);
  });

  it("exists only while every molecule, bond and atom it names does", () => {
    const empty = createPhase4Document("Targets");
    const molecule = createNativeSingleBondMolecule(empty, { x: 100, y: 100 });
    const drawing = applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id, object: molecule }]);
    const objectId = molecule.id;
    const named = { ...targets, moleculeObjectIds: [objectId] };
    const bond = { objectId, bondId: molecule.bonds[0]!.id };
    const atom = { objectId, atomId: molecule.atoms[0]!.id };
    expect(paletteTargetsExist(drawing, { ...named, bondTargets: [bond], atomTargets: [atom], atomLabelTargets: [atom] })).toBe(true);
    expect(paletteTargetsExist(empty, named)).toBe(false);
    expect(paletteTargetsExist(drawing, { ...named, moleculeObjectIds: [objectId, "gone"] })).toBe(false);
    expect(paletteTargetsExist(drawing, { ...named, bondTargets: [bond, { objectId, bondId: "gone" }] })).toBe(false);
    expect(paletteTargetsExist(drawing, { ...named, atomTargets: [{ objectId, atomId: "gone" }] })).toBe(false);
    expect(paletteTargetsExist(drawing, { ...named, atomLabelTargets: [{ objectId, atomId: "gone" }] })).toBe(false);
  });
});
