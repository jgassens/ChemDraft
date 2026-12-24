// @vitest-environment jsdom
// A number typed in a Drawn Structure Settings box and left without Return is sent when the box loses the keyboard,
// which the press in the document window causes. The press and the value reach the document window separately, in
// either order. The owner's rules, with two molecules (A, then B) in tab one and a molecule in tab two:
//   - Return, or a click on the page, applies the number to the molecule it was typed for, one Undo step, whatever
//     that click selects, and changes nothing the click selected;
//   - a click that leaves the tab throws the number away, in both tabs, however long the button was held.
// The first part sends the value as a palette window's event, with the targets the document window broadcast while A
// was selected, so its arrival can be placed anywhere around the press. The second part types into the real boxes: of
// a palette window, and of the toolbar the web build draws in the document window.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import { PaletteWindow } from "./PaletteWindow";
import { createPhase4Document, insertNativeSingleBondMolecule, selectDocumentObjects } from "./documentWorkflow";
import { moleculeStructureBondLengthCommandId, moleculeStructureBondStrokeWidthCommandId } from "./commands";
import { representativeMoleculeBondLengthPx, type MoleculeInspectorTargets } from "./moleculeInspectorModel";
import { commitUserEditForTests } from "./testing/userEditCommit";
import { mountSessionHost, type MountSessionHostOptions, type SessionHost, type SessionPoint } from "./testSupport/sessionDrivers";
import {
  PALETTE_COMMAND_COMMIT_EVENT, TOOLSET_TEXT_STYLE_EVENT, type ToolsetCommandPayload, type ToolsetTextStylePayload
} from "./window-manager";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));

const LIMIT = { timeout: 5000, interval: 5 };
const EMPTY_PAGE: SessionPoint = { x: 700, y: 560 };

function molecules(document: ChemDraftDocument): MoleculeObject[] {
  return document.pages.flatMap(page => page.objects).filter((object): object is MoleculeObject => object.type === "molecule");
}

describe.each(["macos", "windows", "linux"] as const)("a typed number and the click that ends the typing (%s)", platform => {
  let host: SessionHost;
  let paletteRoot: Root | undefined;
  let paletteContainer: HTMLDivElement | undefined;
  /** The latest state the document window sent to its palettes, and every commit a palette sent back. */
  let shown: ToolsetTextStylePayload | undefined;
  let sent: ToolsetCommandPayload[];
  const onShown = (event: Event) => { shown = (event as CustomEvent<ToolsetTextStylePayload>).detail; };
  const onSent = (event: Event) => { sent.push((event as CustomEvent<ToolsetCommandPayload>).detail); };

  let a: MoleculeObject;
  let b: MoleculeObject;
  /** What the palette showed for A: its document and its targets, as a box in it keeps them when the typing begins. */
  let typedForA: { documentKey: string | undefined; moleculeTargets: MoleculeInspectorTargets };
  const forA = () => {
    const targets = shown!.currentMoleculeInspector!.targets;
    expect(targets.moleculeObjectIds, "A is selected").toEqual([a.id]);
    return { documentKey: shown!.documentKey, moleculeTargets: structuredClone(targets) };
  };

  async function mount(options: Partial<MountSessionHostOptions> = {}) {
    let drawing = insertNativeSingleBondMolecule(createPhase4Document("Tab one"), { x: 150, y: 150 });
    drawing = insertNativeSingleBondMolecule(drawing, { x: 480, y: 380 });
    [a, b] = molecules(drawing) as [MoleculeObject, MoleculeObject];
    host = await mountSessionHost({ document: selectDocumentObjects(drawing, drawing.pages[0]!.id, [a.id]), platform, ...options });
    await vi.waitFor(() => expect(shown?.currentMoleculeInspector).toBeDefined(), LIMIT);
    typedForA = forA();
  }

  beforeEach(() => {
    shown = undefined; sent = [];
    window.addEventListener(TOOLSET_TEXT_STYLE_EVENT, onShown);
    window.addEventListener(PALETTE_COMMAND_COMMIT_EVENT, onSent);
  });
  afterEach(async () => {
    window.removeEventListener(TOOLSET_TEXT_STYLE_EVENT, onShown);
    window.removeEventListener(PALETTE_COMMAND_COMMIT_EVENT, onSent);
    if (paletteRoot) await act(async () => paletteRoot!.unmount());
    paletteContainer?.remove();
    paletteRoot = undefined; paletteContainer = undefined;
    await host.dispose();
  });

  const inTab = (id: string) => molecules(host.document()).find(molecule => molecule.id === id);
  const length = (id: string) => representativeMoleculeBondLengthPx(inTab(id)!);
  const selected = () => host.document().selection.objectIds;

  /** A palette's commit arrives: by default 40 px for A, typed while A was selected. */
  async function arrive(detail: Partial<ToolsetCommandPayload> = {}) {
    await act(async () => {
      window.dispatchEvent(new CustomEvent(PALETTE_COMMAND_COMMIT_EVENT,
        { detail: { commandId: moleculeStructureBondLengthCommandId(40), ...typedForA, ...detail } }));
    });
  }
  /** Runs what a release or a click left for after its handlers: a timer set later, of the same length, runs last. */
  async function settled() {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }

  async function press(target: Element, point: SessionPoint = { x: 0, y: 0 }) {
    host.separatePresses();
    await host.pointer(target, "pointerdown", point, 1);
  }
  const pressPage = () => press(host.page(), EMPTY_PAGE);
  const pressB = () => press(host.objectElement(b.id), { x: b.atoms[0]!.x, y: b.atoms[0]!.y });
  async function releaseOnPage(point: SessionPoint) {
    await host.pointerToOwner("pointerup", point, 1);
    await act(async () => { host.page().dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: point.x, clientY: point.y })); });
  }
  async function clickPage() { await pressPage(); await releaseOnPage(EMPTY_PAGE); await settled(); }
  const releaseB = () => releaseOnPage({ x: b.atoms[0]!.x, y: b.atoms[0]!.y });

  const tabButton = (index: number) => host.container.querySelectorAll<HTMLElement>('.document-tab [role="tab"]')[index]!;
  const closeButton = (index: number) => host.container.querySelectorAll<HTMLElement>(".document-tab-close")[index]!;
  const newTabButton = () => host.container.querySelector<HTMLElement>(".document-tab-new")!;
  const tabCount = () => host.container.querySelectorAll(".document-tab").length;
  /** The release over `target` and the click the browser sends there in the same task. */
  async function releaseWithClick(target: HTMLElement) {
    await act(async () => {
      const up = new MouseEvent("pointerup", { bubbles: true, button: 0, buttons: 0 });
      Object.defineProperties(up, { isPrimary: { value: true }, pointerId: { value: 1 }, pointerType: { value: "mouse" } });
      target.dispatchEvent(up);
      target.click();
    });
  }

  /** Tab two, with its own selected molecule unless `blank`; tab one comes back to the front. */
  async function openTabTwo(blank = false) {
    const one = host.activeTabId();
    await host.command("document.new");
    if (!blank) await act(async () => { commitUserEditForTests(insertNativeSingleBondMolecule(host.document(), { x: 300, y: 300 }), "Draw"); });
    await host.command("document.previousTab");
    expect(host.activeTabId()).toBe(one);
    expect(host.canUndo()).toBe(false);
    typedForA = forA();
    return one;
  }
  /** Neither tab took the number, and neither has anything new to undo. Tab two is in front now. */
  async function expectNothingApplied(one: string, tabOne: ChemDraftDocument, tabTwo: ChemDraftDocument | undefined) {
    await settled();
    expect(host.activeTabId()).not.toBe(one);
    if (tabTwo) expect(host.document().pages, "tab two").toEqual(tabTwo.pages);
    else expect(molecules(host.document()), "the new tab").toEqual([]);
    await act(async () => tabButton(0).click());
    await vi.waitFor(() => expect(host.activeTabId()).toBe(one), LIMIT);
    await settled();
    expect(host.document().pages, "tab one").toEqual(tabOne.pages);
    expect(host.canUndo(), "tab one has nothing to undo").toBe(false);
  }
  async function readTabTwo() {
    await host.command("document.nextTab");
    const tabTwo = host.document();
    await host.command("document.previousTab");
    return tabTwo;
  }

  async function expectNumberOnA() {
    await settled();
    await vi.waitFor(() => expect(length(a.id)).toBeCloseTo(40), LIMIT);
  }
  /** The number went to A alone, in one Undo step, and the selection the click made is still there. */
  async function expectAppliedToA(selection: string[]) {
    await expectNumberOnA();
    expect(inTab(b.id), "B is unchanged").toEqual(b);
    expect(selected(), "the click's selection stays").toEqual(selection);
    await settled();
    await host.historyStacks({ past: 1, future: 0 });
    await host.command("edit.undo");
    expect(inTab(a.id), "one Undo restores A").toEqual(a);
    expect(inTab(b.id)).toEqual(b);
    expect(host.canUndo()).toBe(false);
  }

  describe("on the page", () => {
    beforeEach(() => mount());

    it("the click first: the number goes to the molecule it was typed for, with nothing selected", async () => {
      await clickPage();
      expect(selected()).toEqual([]);
      await arrive();
      await expectAppliedToA([]);
    });

    it("the click first: the number goes to the molecule it was typed for, with another one selected", async () => {
      await pressB();
      await releaseB();
      await settled();
      expect(selected()).toEqual([b.id]);
      await arrive();
      await expectAppliedToA([b.id]);
    });

    it("the number between the press and the release on an empty part of the page", async () => {
      await pressPage();
      await arrive();
      expect(inTab(a.id), "it waits for the release").toEqual(a);
      await releaseOnPage(EMPTY_PAGE);
      await expectAppliedToA([]);
    });

    it("the number between the press and the release on another molecule", async () => {
      await pressB();
      await arrive();
      expect(inTab(a.id), "it waits for the release").toEqual(a);
      await releaseB();
      await expectAppliedToA([b.id]);
    });

    it("the number while another molecule is dragged: both the move and the number land, each one Undo step", async () => {
      const start = { x: b.atoms[0]!.x, y: b.atoms[0]!.y };
      await pressB();
      await arrive();
      for (const step of [10, 25, 40]) {
        await host.pointerToOwner("pointermove", { x: start.x + step, y: start.y }, 1);
        await host.flushFrames();
      }
      await releaseOnPage({ x: start.x + 40, y: start.y });
      await expectNumberOnA();
      expect(inTab(b.id)!.atoms[0]!.x - b.atoms[0]!.x, "B moved with the drag").toBeGreaterThan(20);
      expect(length(b.id)).toBeCloseTo(representativeMoleculeBondLengthPx(b));
      await host.historyStacks({ past: 2, future: 0 });
    });

    it("the number while a new bond is being placed: both land, each one Undo step", async () => {
      await host.command("tool.bond");
      await press(host.page(), { x: 300, y: 520 });
      await arrive();
      expect(host.status()).not.toContain("Finish");
      await releaseOnPage({ x: 300, y: 520 });
      await expectNumberOnA();
      expect(molecules(host.document())).toHaveLength(3);
      await host.historyStacks({ past: 2, future: 0 });
    });

    it.each(["pointercancel", "window blur", "a move with no button", "the next press"])("a lost release does not keep the number: %s", async (end) => {
      await pressB();
      await arrive();
      await settled();
      expect(inTab(a.id)).toEqual(a);
      if (end === "pointercancel") await host.pointerToOwner("pointercancel", EMPTY_PAGE, 1);
      else if (end === "window blur") await act(async () => { window.dispatchEvent(new Event("blur")); });
      else if (end === "a move with no button") await host.pointerToOwner("pointermove", { x: b.atoms[0]!.x, y: b.atoms[0]!.y }, 1, { buttons: 0 });
      else await pressPage();
      await expectNumberOnA();
      expect(inTab(b.id)).toEqual(b);
      await settled();
      await host.pointerToOwner("pointerup", EMPTY_PAGE, 1);
      await settled();
      await host.historyStacks({ past: 1, future: 0 });
    });

    // A color, a step or a slider goes to the selection. The release on the empty page clears it, so waiting would lose
    // the value: it is applied as it arrives.
    it("a value that names no targets is not lost to a click on the empty page", async () => {
      await pressPage();
      await arrive({ commandId: moleculeStructureBondStrokeWidthCommandId(3), moleculeTargets: undefined });
      await releaseOnPage(EMPTY_PAGE);
      await settled();
      expect(selected()).toEqual([]);
      expect(inTab(a.id)!.style.bondStrokeWidthPx).toBe(3);
      expect(inTab(b.id)).toEqual(b);
      await host.historyStacks({ past: 1, future: 0 });
    });

    it("changes nothing, and says so, when the molecule is gone; the selected one never takes the number", async () => {
      await host.command("edit.deleteHoveredNativeTarget");
      await vi.waitFor(() => expect(inTab(a.id)).toBeUndefined(), LIMIT);
      await pressB();
      await releaseB();
      await settled();
      const before = host.document();
      await arrive();
      expect(host.document()).toEqual(before);
      expect(host.status()).toBe("Nothing changed: the molecule this number was typed for is gone");
      await host.historyStacks({ past: 1, future: 0 });
    });

    it("changes nothing when a bond it names is gone: the whole molecule never takes the number", async () => {
      const bond = { objectId: a.id, bondId: a.bonds[0]!.id };
      const forBonds = { ...typedForA.moleculeTargets, bondTargets: [bond, { objectId: a.id, bondId: "gone" }] };
      await arrive({ moleculeTargets: forBonds });
      await arrive({ commandId: moleculeStructureBondStrokeWidthCommandId(3), moleculeTargets: forBonds });
      expect(inTab(a.id)).toEqual(a);
      expect(host.status()).toContain("is gone");
      expect(host.canUndo()).toBe(false);
      await arrive({ commandId: moleculeStructureBondStrokeWidthCommandId(3), moleculeTargets: { ...forBonds, bondTargets: [bond] } });
      expect(host.canUndo(), "the same number for the bond that is there").toBe(true);
      expect(inTab(a.id)!.style.bondStrokeWidthPx, "the bond alone took it").toBe(a.style.bondStrokeWidthPx);
    });
  });

  describe("on the tab strip", () => {
    beforeEach(() => mount());

    it("another tab, held: the number arrives before the click and is thrown away", async () => {
      const one = await openTabTwo();
      const [tabOne, tabTwo] = [host.document(), await readTabTwo()];
      await press(tabButton(1));
      await arrive();
      expect(host.document().pages).toEqual(tabOne.pages);
      await releaseWithClick(tabButton(1));
      await expectNothingApplied(one, tabOne, tabTwo);
    });

    it("another tab, fast: the number arrives in the task of the click, or after it, and is thrown away", async () => {
      const one = await openTabTwo();
      const [tabOne, tabTwo] = [host.document(), await readTabTwo()];
      await press(tabButton(1));
      await act(async () => {
        tabButton(1).click();
        window.dispatchEvent(new CustomEvent(PALETTE_COMMAND_COMMIT_EVENT,
          { detail: { commandId: moleculeStructureBondLengthCommandId(40), ...typedForA } }));
      });
      await arrive();
      await expectNothingApplied(one, tabOne, tabTwo);
    });

    it("New tab: the number is thrown away", async () => {
      const one = host.activeTabId();
      const tabOne = host.document();
      await press(newTabButton());
      await arrive();
      await releaseWithClick(newTabButton());
      await vi.waitFor(() => expect(tabCount()).toBe(2), LIMIT);
      await arrive();
      await expectNothingApplied(one, tabOne, undefined);
    });

    it("the close button of this tab, then Cancel: the number is thrown away and the tab stays as it was", async () => {
      await act(async () => { commitUserEditForTests({ ...host.document(), title: "Changed" }, "Rename"); });
      const before = host.document();
      await press(closeButton(0));
      await arrive();
      await releaseWithClick(closeButton(0));
      const question = () => host.container.querySelector<HTMLElement>('[role="dialog"][aria-label="Save changes before closing?"]');
      await vi.waitFor(() => expect(question()).not.toBeNull(), LIMIT);
      await arrive(); // Late, with the question open.
      await act(async () => { [...question()!.querySelectorAll("button")].find(button => button.textContent === "Cancel")!.click(); });
      await vi.waitFor(() => expect(question()).toBeNull(), LIMIT);
      await settled();
      expect(host.document().pages).toEqual(before.pages);
      await host.historyStacks({ past: 1, future: 0 });
      // The tab stayed in front: the next number is an ordinary one again.
      await vi.waitFor(async () => { await arrive(); expect(length(a.id)).toBeCloseTo(40); }, LIMIT);
      await host.historyStacks({ past: 2, future: 0 });
    });

    it("the tab already in front: no tab changes, so the number is applied", async () => {
      await openTabTwo();
      await press(tabButton(0));
      await arrive();
      expect(inTab(a.id)).toEqual(a);
      await releaseWithClick(tabButton(0));
      await expectAppliedToA([a.id]);
    });

    it("a press on another tab, released elsewhere: no tab changes, so the number is applied", async () => {
      const one = await openTabTwo();
      await press(tabButton(1));
      await arrive();
      expect(inTab(a.id)).toEqual(a);
      await host.pointer(host.page(), "pointerup", EMPTY_PAGE, 1);
      await expectAppliedToA([a.id]);
      expect(host.activeTabId()).toBe(one);
    });

    it("closing a tab behind this one: no tab is left, so the number is applied", async () => {
      const one = await openTabTwo(true);
      await press(closeButton(1));
      await arrive();
      await releaseWithClick(closeButton(1));
      await vi.waitFor(() => expect(tabCount()).toBe(1), LIMIT);
      expect(host.activeTabId()).toBe(one);
      await expectAppliedToA([a.id]);
    });

    it("closing a tab behind this one that has unsaved changes brings it to the front: the number is thrown away", async () => {
      const one = await openTabTwo();
      const [tabOne, tabTwo] = [host.document(), await readTabTwo()];
      await press(closeButton(1));
      await arrive();
      await releaseWithClick(closeButton(1));
      const cancel = () => [...host.container.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(button => button.textContent === "Cancel");
      await vi.waitFor(() => expect(cancel()).toBeDefined(), LIMIT);
      await act(async () => cancel()!.click());
      await expectNothingApplied(one, tabOne, tabTwo);
    });

    it("pointercancel: no tab changes, so the number is applied", async () => {
      await openTabTwo();
      await press(tabButton(1));
      await arrive();
      await host.pointer(tabButton(1), "pointercancel", { x: 0, y: 0 }, 1);
      await expectAppliedToA([a.id]);
    });

    it("a value that names no targets waits for the click too, and is thrown away with the tab", async () => {
      const one = await openTabTwo();
      const [tabOne, tabTwo] = [host.document(), await readTabTwo()];
      await press(tabButton(1));
      await arrive({ moleculeTargets: undefined });
      await releaseWithClick(tabButton(1));
      await expectNothingApplied(one, tabOne, tabTwo);
    });
  });

  // The real boxes. jsdom never moves the focus on a press by itself.
  //   - A palette window: its box is in another document, and the press takes the keyboard from that whole window.
  //     `keyboardLeavesPaletteWindow` stands for that. (Both are in one document here, so the press may do it first.)
  //   - The toolbar in the document window: the canvas prevents the default action of the press, so a browser leaves
  //     the focus where it is, as jsdom does. Nothing stands for the browser: these cases never blur the box by hand.
  describe.each(["a palette window", "the toolbar in the document window"] as const)("typed in %s", surface => {
    let box: () => HTMLInputElement;
    beforeEach(async () => {
      if (surface === "a palette window") {
        await mount();
        paletteContainer = document.createElement("div");
        document.body.append(paletteContainer);
        paletteRoot = createRoot(paletteContainer);
        await act(async () => paletteRoot!.render(createElement(PaletteWindow, { toolsetId: "core.drawnStructureSettings", platform })));
        await settled();
        box = () => paletteContainer!.querySelector<HTMLInputElement>('input[type="number"][aria-label="Target bond length"]')!;
      } else {
        await mount({ nativePalette: false, props: { initialPaletteMode: "floating" } });
        await host.command("tool.settings");
        box = () => host.container.querySelector<HTMLInputElement>('input[type="number"][aria-label="Target bond length"]')!;
      }
      expect(box().disabled).toBe(false);
      // jsdom lays nothing out: without a size the canvas takes no press for one on the drawing, and never the keyboard.
      Object.defineProperties(canvas(), { clientWidth: { value: 792 }, clientHeight: { value: 612 } });
    });
    const canvas = () => host.container.querySelector<HTMLElement>(".canvas-region")!;
    async function type(text: string) {
      await act(async () => {
        box().focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), text);
        box().dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
      });
      expect(box().value).toBe(text);
    }
    async function keyboardLeavesPaletteWindow() {
      if (surface !== "a palette window") return;
      await act(async () => box()?.blur());
      await act(async () => { await Promise.resolve(); });
    }
    const pressEnter = () => act(async () => { box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    /** After a click on the page the keys go to the drawing, as they do when no box had the focus. */
    const expectKeyboardOnDrawing = () => {
      if (surface === "a palette window") return; // The window system moves the keyboard between two windows.
      expect(document.activeElement === canvas(), "the drawing has the keyboard").toBe(true);
    };

    it("a click on another molecule applies the number to the one it was typed for; the box shows the other's value", async () => {
      await type("40");
      await pressB();
      await keyboardLeavesPaletteWindow();
      expect(inTab(a.id), "it waits for the release").toEqual(a);
      await releaseB();
      await expectNumberOnA();
      expectKeyboardOnDrawing();
      expect(Number(box().value)).toBeCloseTo(representativeMoleculeBondLengthPx(b), 1);
      await expectAppliedToA([b.id]);
    });

    it("a number typed right after the click on another molecule goes to that one", async () => {
      await type("40");
      await pressB();
      await keyboardLeavesPaletteWindow();
      await releaseB();
      await type("50");
      await pressEnter();
      await vi.waitFor(() => expect(length(b.id)).toBeCloseTo(50), LIMIT);
      await expectNumberOnA();
      expect(selected()).toEqual([b.id]);
      await host.historyStacks({ past: 2, future: 0 });
    });

    it("a click on the empty page applies it once", async () => {
      await type("40");
      await pressPage();
      await keyboardLeavesPaletteWindow();
      expect(inTab(a.id), "it waits for the release").toEqual(a);
      await releaseOnPage(EMPTY_PAGE);
      await settled();
      expect(selected()).toEqual([]);
      expect(box()?.disabled ?? true).toBe(true);
      expectKeyboardOnDrawing();
      await expectAppliedToA([]);
    });

    it("a click on the molecule itself applies it", async () => {
      await type("40");
      const at = { x: a.atoms[0]!.x, y: a.atoms[0]!.y };
      await press(host.objectElement(a.id), at);
      await keyboardLeavesPaletteWindow();
      expect(inTab(a.id), "it waits for the release").toEqual(a);
      await releaseOnPage(at);
      await expectNumberOnA();
      expectKeyboardOnDrawing();
      await expectAppliedToA(selected());
    });

    it("a held click on another tab applies it in neither tab", async () => {
      const one = await openTabTwo();
      const [tabOne, tabTwo] = [host.document(), await readTabTwo()];
      await type("40");
      await press(tabButton(1));
      await keyboardLeavesPaletteWindow();
      expect(document.activeElement, "the edit ended with the press").not.toBe(box());
      expect(host.document().pages).toEqual(tabOne.pages);
      await releaseWithClick(tabButton(1));
      await expectNothingApplied(one, tabOne, tabTwo);
      if (surface === "a palette window") expect(sent, "the box did send it").toHaveLength(1);
    });

    // Pointer 1 holds a drag of B, so the canvas refuses the press of pointer 2.
    it.runIf(surface !== "a palette window")("a press the canvas refuses stops no drag and loses no number", async () => {
      const start = { x: b.atoms[0]!.x, y: b.atoms[0]!.y };
      await pressB();
      await host.pointerToOwner("pointermove", { x: start.x + 25, y: start.y }, 1);
      await host.flushFrames();
      await type("50");
      await host.pointer(host.page(), "pointerdown", EMPTY_PAGE, 2);
      await host.pointer(host.page(), "pointerup", EMPTY_PAGE, 2);
      await settled();
      await host.pointerToOwner("pointermove", { x: start.x + 40, y: start.y }, 1);
      await host.flushFrames();
      await releaseOnPage({ x: start.x + 40, y: start.y });
      await settled();
      expect(inTab(b.id)!.atoms[0]!.x - start.x, "the drag went on to its end").toBeGreaterThan(30);
      expect(length(b.id)).toBeCloseTo(representativeMoleculeBondLengthPx(b));
      expect(box().value).toBe("50");
      await clickPage();
      await vi.waitFor(() => expect(length(b.id)).toBeCloseTo(50), LIMIT);
      expect(inTab(a.id)).toEqual(a);
      await host.historyStacks({ past: 2, future: 0 });
    });

    it("Return applies it to the shown molecule at once", async () => {
      await type("40");
      await pressEnter();
      await expectAppliedToA([a.id]);
    });
  });
});
