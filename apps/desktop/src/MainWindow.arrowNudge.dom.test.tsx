// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatch, moleculeToMolfileV2000, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import * as OCL from "openchemlib";
import { planTableLayout } from "@chemdraft/layout-engine";
import { MainWindow } from "./MainWindow";
import { createPhase4Document, insertNativeSingleBondMolecule, insertNativeTextObject, selectDocumentObjects,
  insertTableIntoDocument } from "./documentWorkflow";
import { getAssistantHistoryPort } from "./assistant/historyPort";
import { MemoryStorage } from "./testSupport/memoryStorage";
import { ammoniumElectronMarkDropFixture, dropMark } from "./testSupport/electronMarkDropFixture";
import { DOM_COMMAND_EVENT } from "./window-manager";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => <canvas /> }));
const search = vi.hoisted(() => vi.fn(async (): Promise<boolean | undefined> => true));
vi.mock("./structureSearch", async original => ({ ...await original<typeof import("./structureSearch")>(),
  createStructureSearchController: () => search,
  structureSearchCommands: () => ["pubchem", "reaxys"].map(site => ({
    id: `search.${site}`, title: site, icon: "export", source: "core", category: "tools", enabled: true
  }))
}));
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

describe.each(["macos", "windows"] as const)("canvas arrow nudge (%s)", platform => {
  let root: Root, container: HTMLDivElement, canvas: HTMLElement;
  const current = () => getAssistantHistoryPort().read("initial")!;
  const molecule = (document = current()) => document.pages.flatMap(page => page.objects)
    .find((object): object is MoleculeObject => object.type === "molecule")!;
  const canonical = (document = current()) => OCL.Molecule.fromMolfile(moleculeToMolfileV2000(molecule(document), {
    unknownBondOrders: "refuse", fromDocFrame: true, kekuleBondOrders: new Map()
  }).contents).toSmiles();
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("localStorage", new MemoryStorage());
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    Element.prototype.setPointerCapture ??= () => {};
    Element.prototype.releasePointerCapture ??= () => {};
    Element.prototype.hasPointerCapture ??= () => false;
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount()); container.remove();
    vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  });
  async function mount(selected = true, text = false, tool = "tool.select", table = false, offset?: { x: number; y: number }) {
    let initialDocument = insertNativeSingleBondMolecule(createPhase4Document("Arrow nudge"), { x: 200, y: 200 });
    if (offset) {
      initialDocument = structuredClone(initialDocument);
      const item = molecule(initialDocument);
      item.x += offset.x; item.y += offset.y;
      item.atoms.forEach(atom => { atom.x += offset.x; atom.y += offset.y; });
    }
    if (text) initialDocument = insertNativeTextObject(initialDocument, { x: 350, y: 250 }, "Conditions");
    if (table) initialDocument = insertTableIntoDocument(initialDocument, {
      rows: 2, columns: 2, headerRows: 0, preset: "grid", center: { x: 400, y: 350 },
      newId: prefix => `${prefix}-${crypto.randomUUID()}`
    });
    initialDocument = selectDocumentObjects(initialDocument, initialDocument.pages[0].id,
      selected ? [molecule(initialDocument).id] : []);
    await mountDocument(initialDocument, tool);
  }
  async function mountDocument(initialDocument: ChemDraftDocument, tool = "tool.select") {
    await act(async () => root.render(<MainWindow initialDocument={initialDocument} initialActiveToolCommandId={tool}
      initialPaletteMode="hidden" initialRulersVisible={false} initialCrosshairsVisible={false}
      nativePalette={false} shortcutPlatform={platform} />));
    canvas = container.querySelector<HTMLElement>(".canvas-region")!;
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) };
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rect);
    }
    await act(async () => canvas.focus());
  }
  async function key(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.activeElement!) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    await act(async () => target.dispatchEvent(event));
    return event;
  }
  async function command(commandId: string) {
    await act(async () => window.dispatchEvent(new CustomEvent(DOM_COMMAND_EVENT, { detail: { commandId } })));
  }
  const undo = () => key("z", platform === "macos" ? { metaKey: true } : { ctrlKey: true }, canvas);
  const redo = () => key("z", { shiftKey: true, ...(platform === "macos" ? { metaKey: true } : { ctrlKey: true }) }, canvas);
  async function pointer(target: Element, type: string, point: { x: number; y: number }, shiftKey = false) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0,
      buttons: type === "pointerdown" ? 1 : 0, clientX: point.x, clientY: point.y, shiftKey });
    Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    await act(async () => target.dispatchEvent(event));
  }
  function expectTranslation(before: ChemDraftDocument, dx: number, dy: number) {
    expect(molecule().atoms).toEqual(molecule(before).atoms.map(atom => ({ ...atom, x: atom.x + dx, y: atom.y + dy })));
    expect(molecule().bonds).toEqual(molecule(before).bonds);
    expect(canonical()).toBe(canonical(before));
  }

  it("selects a molecule, nudges Right three times including auto-repeat, and undoes in one step", async () => {
    await mount(false);
    await key("a", platform === "macos" ? { metaKey: true } : { ctrlKey: true });
    const before = current();
    expect(before.selection.objectIds).toEqual([molecule().id]);
    for (let i = 0; i < 3; i++) expect((await key("ArrowRight", { repeat: i > 0 })).defaultPrevented).toBe(true);
    expectTranslation(before, 3, 0);
    const after = current();
    await undo();
    expect(current().pages).toEqual(before.pages);
    await undo(); // No second nudge entry remains.
    expect(current().pages).toEqual(before.pages);
    await redo();
    expect(current().pages).toEqual(after.pages);
  });
  it("Shift+Down moves ten document units toward positive y", async () => {
    await mount(); const before = current();
    expect((await key("ArrowDown", { shiftKey: true })).defaultPrevented).toBe(true);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Moved selection down by 10 px");
    expectTranslation(before, 0, 10);
    await undo(); expect(current().pages).toEqual(before.pages);
  });
  // 1.2.7 sign rule: a nudge never changes which atom a sign belongs to. Before the redesign the second press took the +
  // out of N's radius and removed N's charge ("Charge removed from N"); now every press only moves the sign, N keeps +1,
  // and the burst is one plain move.
  it("keeps N's charge through a whole arrow nudge burst that takes its + out of the old radius", async () => {
    const { document, nitrogen } = ammoniumElectronMarkDropFixture();
    const mark = dropMark(document);
    const nearEdge = applyPatch(document, { op: "updateObject", objectId: mark.id, changes: {
      x: nitrogen.x + 24 - mark.width / 2, y: nitrogen.y - mark.height / 2
    } });
    await mountDocument(selectDocumentObjects(nearEdge, nearEdge.pages[0].id, [mark.id]));
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const before = current();
    const status = () => container.querySelector("[data-status-message]")?.textContent;
    await key("ArrowRight");
    expect(dropMark(current()).anchor).toEqual(mark.anchor);
    expect(molecule().atoms[0].formalCharge).toBe(1);
    await key("ArrowRight", { repeat: true });
    const after = current();
    expect(dropMark(after).anchor).toEqual(mark.anchor);
    expect(dropMark(after).atomAssociation).toBe("explicit");
    expect(molecule().atoms[0].formalCharge).toBe(1);
    expect(status() ?? "").not.toMatch(/Charge/);
    await key("ArrowRight", { repeat: true });
    const final = current();
    expect(dropMark(final).x).toBe(dropMark(after).x + 1);
    expect(molecule().atoms[0].formalCharge).toBe(1);
    await undo();
    expect(current()).toEqual(before);
    await redo();
    expect(current()).toEqual(final);
  });
  function twoPageDrawing() {
    let initial = insertNativeSingleBondMolecule(createPhase4Document("Page 2 nudge"), { x: 200, y: 200 });
    initial = structuredClone(insertNativeTextObject(initial, { x: 300, y: 250 }, "Conditions"));
    const page = initial.pages[0];
    page.width = 900; page.height = 700;
    page.layout = { ...page.layout!, widthPx: 900, heightPx: 700 };
    const text = page.objects.find(object => object.type === "text")!;
    initial.pages = [{ ...page, id: "page-before", width: 250, height: 250,
      layout: { ...page.layout, widthPx: 250, heightPx: 250 },
      objects: [{ ...text, id: "text-before", x: 20, y: 20 }] }, page];
    return initial;
  }
  // Page 2 is not rendered by MainWindow yet; seed its object selection and exercise keyboard routing.
  // Mixed atom-part/text movement is covered directly in arrowNudge.test.ts.
  it.each(["text", "molecule", "mixed molecule and text"])("nudges page 2 %s with real arrow events", async kind => {
    const initial = twoPageDrawing();
    const page = initial.pages[1];
    const text = page.objects.find(object => object.type === "text")!;
    const item = molecule(initial);
    const ids = kind === "text" ? [text.id]
      : kind === "molecule" ? [item.id] : [item.id, text.id];
    await mountDocument(selectDocumentObjects(initial, page.id, ids));
    const before = current();
    expect(before.selection.pageId).toBe(page.id);
    expect((await key("ArrowRight", {}, canvas)).defaultPrevented).toBe(true);
    expect(current().pages[1].objects.find(object => object.id === text.id)?.x)
      .toBe(text.x + (ids.includes(text.id) ? 1 : 0));
    expect(molecule().atoms).toEqual(molecule(before).atoms.map(atom => ({ ...atom,
      x: atom.x + (kind !== "text" ? 1 : 0) })));
    expect(molecule().bonds).toEqual(molecule(before).bonds);
    expect(canonical()).toBe(canonical(before));
    expect(current().pages[0]).toEqual(before.pages[0]);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Moved selection right by 1 px");
    await undo(); expect(current().pages).toEqual(before.pages);
  });
  it.each([false, true])("clamps page 2 nudges at its right edge (multiple objects: %s)", async multiple => {
    const initial = twoPageDrawing();
    const page = initial.pages[1];
    const text = page.objects.find(object => object.type === "text")!;
    text.x = page.width - text.width - 1;
    await mountDocument(selectDocumentObjects(initial, page.id, multiple ? [text.id, molecule(initial).id] : [text.id]));
    const before = current();
    await key("ArrowRight", { shiftKey: true });
    expect(current().pages[1].objects.find(object => object.id === text.id)?.x).toBe(page.width - text.width);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Moved selection right by 1 px");
    const edge = current();
    await key("ArrowRight");
    expect(current()).toBe(edge);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Selection is already at the page edge");
    expect(current().pages[0]).toEqual(before.pages[0]);
    await undo(); expect(current().pages).toEqual(before.pages);
  });
  it("reports the clamped distance and an unchanged selection at the page edge", async () => {
    await mount();
    for (let i = 0; i < 25; i++) await key("ArrowLeft", { shiftKey: true });
    await key("ArrowRight");
    const before = current();
    await key("ArrowLeft", { shiftKey: true });
    const dx = molecule().atoms[0].x - molecule(before).atoms[0].x;
    expect(dx).toBeLessThan(0);
    expect(dx).toBeGreaterThan(-10);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(`Moved selection left by ${Math.round(-dx * 1000) / 1000} px`);
    const edge = current();
    await key("ArrowLeft");
    expect(current()).toBe(edge);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Selection is already at the page edge");
  });
  it("reports both actual directions when an off-page molecule is pulled back", async () => {
    await mount(true, false, "tool.select", false, { x: -300, y: -300 });
    const before = current();
    await key("ArrowLeft");
    const dx = molecule().atoms[0].x - molecule(before).atoms[0].x;
    const dy = molecule().atoms[0].y - molecule(before).atoms[0].y;
    expect(dx).toBeGreaterThan(0); expect(dy).toBeGreaterThan(0);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      `Moved selection by ${Math.round(dx * 1000) / 1000} px right and ${Math.round(dy * 1000) / 1000} px down`);
  });
  it("reports a search only after the browser opens", async () => {
    await mount();
    search.mockResolvedValueOnce(true);
    await command("search.pubchem");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Opened PubChem search");
    search.mockResolvedValueOnce(undefined);
    await command("search.reaxys");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Opened PubChem search");
    search.mockResolvedValueOnce(true);
    await command("search.reaxys");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Opened Reaxys search");
  });
  it.each(["idle", "other key", "pointer", "pointer motion", "command", "selection"])("ends the burst on %s", async boundary => {
    await mount(); const before = current();
    await key("ArrowRight");
    if (boundary === "idle") {
      const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 1001);
    } else if (boundary === "other key") await key("a");
    else if (boundary === "command") await command("view.zoomIn");
    else if (boundary === "selection") await command("edit.selectAll");
    else await pointer(container, boundary === "pointer motion" ? "pointermove" : "pointerdown", { x: 0, y: 0 });
    await key("ArrowRight", {}, canvas);
    expectTranslation(before, 2, 0);
    await undo(); expectTranslation(before, 1, 0);
    await undo(); expect(current().pages).toEqual(before.pages);
  });
  it("allows direction/size changes within a burst", async () => {
    await mount(); const before = current();
    await key("ArrowLeft"); await key("ArrowDown", { shiftKey: true }); await key("ArrowUp");
    expectTranslation(before, -1, 9);
    await undo(); expect(current().pages).toEqual(before.pages);
  });
  it.each(["Shift", "Control", "Alt", "Meta", "CapsLock"])("keeps a burst across a %s keydown", async modifier => {
    await mount(); const before = current();
    await key("ArrowRight");
    await key(modifier, modifier === "Shift" ? { shiftKey: true } : {});
    await key("ArrowDown", { shiftKey: true });
    await act(async () => canvas.dispatchEvent(new KeyboardEvent("keyup", { key: modifier, bubbles: true })));
    expectTranslation(before, 1, 10);
    await undo(); expect(current().pages).toEqual(before.pages);
  });
  it("keeps a held key in the same burst while clamped at the page edge", async () => {
    await mount(); const before = current();
    for (let i = 0; i < 20; i++) await key("ArrowLeft", { shiftKey: true, repeat: i > 0 });
    const edge = current();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    for (let i = 1; i <= 3; i++) {
      clock.mockReturnValue(now + 800 * i);
      await key("ArrowLeft", { repeat: true });
      expect(current()).toBe(edge);
    }
    await key("ArrowRight");
    await undo(); expect(current().pages).toEqual(before.pages);
  });
  it("nudges a selected atom fragment without moving the other atom, then undoes the burst", async () => {
    await mount(false);
    const atom = molecule().atoms[0];
    const target = () => container.querySelector(`[data-object-id="${molecule().id}"]`)!;
    await pointer(target(), "pointerdown", atom, true);
    await pointer(target(), "pointerup", atom, true);
    const before = current();
    await key("ArrowRight", {}, canvas); await key("ArrowRight", { repeat: true }, canvas);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Moved selection right by 1 px");
    expect(molecule().atoms).toEqual(molecule(before).atoms.map(candidate => candidate.id === atom.id
      ? { ...candidate, x: candidate.x + 2 } : candidate));
    expect(canonical()).toBe(canonical(before));
    await undo(); expect(current().pages).toEqual(before.pages);
  });
  it("reports movement of another object after Undo and an edge-clamped atom nudge", async () => {
    const initial = structuredClone(insertNativeTextObject(
      insertNativeSingleBondMolecule(createPhase4Document("Nudge after undo"), { x: 200, y: 200 }),
      { x: 350, y: 250 }, "Conditions"));
    const item = molecule(initial);
    item.atoms[1].x = initial.pages[0].width;
    const text = initial.pages[0].objects.find(object => object.type === "text")!;
    await mountDocument(selectDocumentObjects(initial, initial.pages[0].id, [text.id]));
    const selectAtom = async (index: number) => {
      const target = container.querySelector(`[data-object-id="${item.id}"]`)!;
      const atom = molecule().atoms[index];
      await pointer(target, "pointerdown", atom, true);
      await pointer(target, "pointerup", atom, true);
    };
    await selectAtom(0);
    await key("ArrowRight", {}, canvas);
    await undo();
    await selectAtom(0);
    await selectAtom(1);
    const before = current();
    await key("ArrowRight", {}, canvas);
    expect(molecule().atoms[1].x).toBe(before.pages[0].width);
    expect(current().pages[0].objects.find(object => object.id === text.id)!.x).toBe(text.x + 1);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Moved selection right by 1 px");
  });
  it("breaks equal opposing nudge distances in page object order", async () => {
    const initial = structuredClone(insertNativeTextObject(
      insertNativeSingleBondMolecule(createPhase4Document("Nudge tie"), { x: 200, y: 200 }),
      { x: 350, y: 250 }, "Conditions"));
    const page = initial.pages[0];
    const text = page.objects.find(object => object.type === "text")!;
    text.x = page.width - text.width + 1;
    await mountDocument(selectDocumentObjects(initial, page.id, [text.id]));
    const atom = molecule().atoms[0];
    const target = container.querySelector(`[data-object-id="${molecule().id}"]`)!;
    await pointer(target, "pointerdown", atom, true);
    await pointer(target, "pointerup", atom, true);
    const before = current();
    await key("ArrowRight", {}, canvas);
    expect(molecule().atoms[0].x - molecule(before).atoms[0].x).toBe(1);
    expect(current().pages[0].objects.find(object => object.id === text.id)!.x - text.x).toBe(-1);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Moved selection right by 1 px");
  });
  it("leaves empty selections unchanged and adds no undo entry", async () => {
    await mount(false); const before = current();
    for (const keyName of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      expect((await key(keyName)).defaultPrevented).toBe(false);
    }
    expect(current()).toBe(before);
    await undo(); expect(current()).toBe(before);
  });
  it.each(["metaKey", "ctrlKey", "altKey"])("leaves %s+arrows alone", async modifier => {
    await mount(); const before = current();
    for (const shiftKey of [false, true]) {
      expect((await key("ArrowRight", { [modifier]: true, shiftKey })).defaultPrevented).toBe(false);
    }
    expect(current()).toBe(before);
    await undo(); expect(current()).toBe(before);
  });
  it.each(["input", "textarea", "select", "contenteditable", "checkbox", "button"])("leaves focused %s arrow navigation alone", async kind => {
    await mount();
    const control = document.createElement(kind === "contenteditable" ? "div" : kind === "checkbox" ? "input" : kind);
    if (kind === "contenteditable") { control.contentEditable = "true"; control.setAttribute("contenteditable", "true"); control.tabIndex = 0; }
    if (kind === "checkbox") (control as HTMLInputElement).type = "checkbox";
    container.append(control); await act(async () => control.focus());
    const before = current();
    expect((await key("ArrowRight")).defaultPrevented).toBe(false);
    expect((await key("ArrowDown", { shiftKey: true })).defaultPrevented).toBe(false);
    // Even an event dispatched at the canvas cannot bypass the focused-field guard.
    expect((await key("ArrowLeft", {}, canvas)).defaultPrevented).toBe(false);
    expect(current()).toBe(before);
  });
  it.each(["atom", "text"])("keeps arrows available to a real open %s editor", async kind => {
    await mount(true, true, kind === "atom" ? "tool.atom" : "tool.text");
    if (kind === "atom") {
      const atom = molecule().atoms[0];
      await pointer(container.querySelector(`[data-object-id="${molecule().id}"]`)!, "pointerdown", atom);
    } else {
      const text = current().pages[0].objects.find(object => object.type === "text")!;
      const glyph = container.querySelector(`[data-page-svg-object-visual="${text.id}"] text`)!;
      await pointer(glyph, "pointerdown", { x: text.x + 5, y: text.y + 5 });
      await pointer(glyph, "pointerup", { x: text.x + 5, y: text.y + 5 });
    }
    const editor = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      kind === "atom" ? '[data-atom-label-editor="true"]' : ".text-object-editor")!;
    expect(editor).not.toBeNull();
    await act(async () => editor.focus());
    const before = current(); editor.setSelectionRange(0, 0);
    expect((await key("ArrowRight")).defaultPrevented).toBe(false);
    // The text editor moves vertically over its rendered lines itself (docs/plans/textbox-behavior.md
    // K3), so it consumes ArrowDown; the atom label input leaves it to the browser. Neither nudges.
    expect((await key("ArrowDown", { shiftKey: true })).defaultPrevented).toBe(kind === "text");
    expect(current()).toBe(before);
    expect(document.activeElement).toBe(editor);
    // jsdom has no native caret default action; unprevented real DOM events are the contract here.
  });
  it("keeps table-cell arrow navigation inside the editor", async () => {
    await mount(true, false, "tool.select", true);
    const table = current().pages[0].objects.find(object => object.type === "table")!;
    const box = planTableLayout(table).cells[0].box;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const target = () => container.querySelector("[data-table-hit-target]")!;
    for (let i = 0; i < 2; i++) {
      await pointer(target(), "pointerdown", point); await pointer(target(), "pointerup", point);
    }
    await act(async () => target().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true,
      detail: 2, clientX: point.x, clientY: point.y })));
    const editor = container.querySelector<HTMLTextAreaElement>("[data-table-cell-editor] textarea")!;
    expect(editor).not.toBeNull();
    await act(async () => editor.focus());
    const before = current();
    await key("ArrowRight"); await key("ArrowDown", { shiftKey: true });
    expect(current().pages).toEqual(before.pages);
    expect(container.querySelector("[data-table-cell-editor] textarea")).not.toBeNull();
  });
});
