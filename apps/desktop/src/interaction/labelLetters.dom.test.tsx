// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import {
  applyPatch,
  ChemDraftSyntheticStylePreset,
  stylePresetToObjectStyle,
  type ChemDraftDocument,
  type ElectronMarkObject,
  type MoleculeAtom,
  type MoleculeObject,
  type Point
} from "@chemdraft/chem-core";
import { atomLabelAtPoint, nativeAtomLabelPressBoxes } from "@chemdraft/layout-engine";
import { inChainGroupFiles } from "../../../../packages/cdx-compat/src/labelEnds.testkit";
import { letterInk } from "../testSupport/letterInk";
import { MainWindow } from "../MainWindow";
import {
  applyChargeToolAtNativeAtom,
  createPhase4Document,
  insertSmilesMolecule,
  normalizeCommittedDocument,
  type NativeMoleculeDeleteTarget
} from "../documentWorkflow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const style = stylePresetToObjectStyle(ChemDraftSyntheticStylePreset);
const distance = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y);

function labeledMolecule(element: string, formalCharge = 0, extra: Partial<MoleculeAtom> = {}): MoleculeObject {
  return {
    id: `molecule-${element}`,
    type: "molecule",
    x: 240,
    y: 250,
    width: 120,
    height: 100,
    rotation: 0,
    structure: "",
    structureFormat: "smiles",
    superatoms: [],
    rGroups: [],
    style,
    atoms: [
      { id: "label", element, formalCharge, x: 300, y: 300, labelLiteral: true, ...extra },
      { id: "neighbor", element: "C", formalCharge: 0, x: 278, y: 300 }
    ],
    bonds: [{ id: "bond", fromAtomId: "neighbor", toAtomId: "label", order: "single" }]
  };
}

function documentWith(molecule: MoleculeObject): ChemDraftDocument {
  const document = createPhase4Document("Label letter presses");
  return { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
}

function nh2Chain(): MoleculeObject {
  const molecule = labeledMolecule("NH2");
  return {
    ...molecule,
    atoms: [...molecule.atoms, { id: "lower", element: "C", formalCharge: 0, x: 299, y: 319 }],
    bonds: [...molecule.bonds, { id: "lower-bond", fromAtomId: "label", toAtomId: "lower", order: "single" }]
  };
}

function lonePairDocument(): ChemDraftDocument {
  const inserted = normalizeCommittedDocument(insertSmilesMolecule(
    createPhase4Document("Lone pair over a label"),
    { x: 300, y: 300 },
    oclAdapter.depictSmiles2D("C/C=C/CN"),
    "C/C=C/CN"
  ));
  const molecule = inserted.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const nitrogen = molecule.atoms.find((atom) => atom.element === "N")!;
  return applyChargeToolAtNativeAtom(inserted, { kind: "lone-pair" }, {
    objectId: molecule.id, kind: "atom", atomId: nitrogen.id, distanceToPointer: 0
  });
}

function conhWithSelectedNeighbor(): ChemDraftDocument {
  const opened = openChemDraftPayload(inChainGroupFiles.CONH!).document;
  if (!opened) throw new Error("Expected the in-chain CONH fixture to open");
  const document = normalizeCommittedDocument(opened, { preserveElectronMarks: true });
  const molecule = document.pages[0]!.objects[0]!;
  if (molecule.type !== "molecule") throw new Error("Expected the imported molecule");
  const neighbor = molecule.atoms.find((atom) => atom.element === "F")!;
  const outer: MoleculeAtom = {
    id: "ch2-outer", element: "C", formalCharge: 0, x: neighbor.x - 22, y: neighbor.y + 20
  };
  const changed: MoleculeObject = {
    ...molecule,
    atoms: [...molecule.atoms.map((atom) => atom.id === neighbor.id ? { ...atom, element: "C" } : atom), outer],
    bonds: [...molecule.bonds, { id: "ch2-bond", fromAtomId: outer.id, toAtomId: neighbor.id, order: "single" }]
  };
  return normalizeCommittedDocument(applyPatch(document, {
    op: "updateObject", objectId: molecule.id, changes: changed
  }));
}

describe("Select presses and hover keys on every part of a label", () => {
  let root: Root;
  let container: HTMLDivElement;
  let captured: Element | undefined;
  let scale = 1;
  let descriptors: Array<PropertyDescriptor | undefined>;
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;

  beforeEach(() => {
    captured = undefined;
    scale = 1;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now += 1000);
    descriptors = captureMethods.map((name) => Object.getOwnPropertyDescriptor(Element.prototype, name));
    const methods = {
      setPointerCapture(this: Element) { captured = this; },
      releasePointerCapture() { captured = undefined; },
      hasPointerCapture(this: Element) { return captured === this; }
    };
    for (const name of captureMethods) Object.defineProperty(Element.prototype, name, { configurable: true, value: methods[name] });
    window.history.replaceState(null, "", "/?agentBridge=1");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    captureMethods.forEach((name, index) => {
      const descriptor = descriptors[index];
      if (descriptor) Object.defineProperty(Element.prototype, name, descriptor);
      else Reflect.deleteProperty(Element.prototype, name);
    });
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  const snapshot = () => window.__CHEMDRAFT_AGENT__!.snapshot();
  const current = () => snapshot().document;
  const page = () => container.querySelector<HTMLElement>(".page")!;
  const molecule = () => {
    const object = current().pages[0]!.objects.find((candidate) => candidate.type === "molecule")!;
    if (object.type !== "molecule") throw new Error("Expected the molecule");
    return object;
  };
  const mark = () => current().pages[0]!.objects.find((object): object is ElectronMarkObject => object.type === "electron-mark")!;
  const markGrabBounds = () => {
    const catcher = container.querySelector(`[data-electron-mark-hit-target="${mark().id}"]`)!;
    const number = (name: string) => Number(catcher.getAttribute(name));
    return { x: number("x"), y: number("y"), width: number("width"), height: number("height") };
  };

  async function mount(initialDocument: ChemDraftDocument, percent = 100) {
    captured = undefined;
    scale = 1;
    await act(async () => root.render(createElement(MainWindow, {
      initialDocument,
      initialActiveToolCommandId: "tool.select",
      initialCrosshairsVisible: false,
      initialRulersVisible: false,
      initialPaletteMode: "hidden",
      nativePalette: true
    })));
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => ({
        x: 0, y: 0, left: 0, top: 0, right: 792 * scale, bottom: 612 * scale,
        width: 792 * scale, height: 612 * scale, toJSON: () => ({})
      });
    }
    if (percent !== 100) {
      await act(async () => { await window.__CHEMDRAFT_AGENT__!.command("view.zoomPercent.400"); });
      await act(async () => { await window.__CHEMDRAFT_AGENT__!.command("view.zoomOut"); });
      scale = percent / 100;
      expect(snapshot().viewport).toMatchObject({ scale });
    }
  }

  function elementAt(point: Point): Element {
    const number = (element: Element, name: string) => Number(element.getAttribute(name));
    const catches = (element: Element) => {
      if (element.tagName === "circle") {
        return distance(point, { x: number(element, "cx"), y: number(element, "cy") }) <= number(element, "r") + 1 / scale;
      }
      if (element.tagName === "rect") {
        const x = number(element, "x"), y = number(element, "y");
        return point.x >= x && point.x <= x + number(element, "width") && point.y >= y && point.y <= y + number(element, "height");
      }
      const from = { x: number(element, "x1"), y: number(element, "y1") };
      const to = { x: number(element, "x2"), y: number(element, "y2") };
      const length = distance(from, to);
      const along = ((point.x - from.x) * (to.x - from.x) + (point.y - from.y) * (to.y - from.y)) / length ** 2;
      return along >= 0 && along <= 1 && distance(point, {
        x: from.x + (to.x - from.x) * along,
        y: from.y + (to.y - from.y) * along
      }) <= 10 / scale;
    };
    const targets = [...container.querySelectorAll(
      "[data-electron-mark-hit-target], .native-atom-hit-target, .native-bond-hit-target"
    )].reverse();
    return targets.find(catches) ?? page();
  }

  async function pointer(
    type: "pointerdown" | "pointermove" | "pointerup",
    point: Point,
    modifiers: { altKey?: boolean; shiftKey?: boolean } = {},
    directTarget?: Element
  ) {
    const target = captured ?? directTarget ?? elementAt(point);
    await act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: type === "pointermove" && !captured ? 0 : 1,
        clientX: point.x * scale,
        clientY: point.y * scale,
        ...modifiers
      });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
    return target;
  }

  async function click(point: Point, modifiers: { altKey?: boolean; shiftKey?: boolean } = {}, directTarget?: Element) {
    await pointer("pointerdown", point, modifiers, directTarget);
    await pointer("pointerup", point, modifiers, directTarget);
  }

  const command = (id: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
  const key = (value: string) => act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
  });

  function highlightedAtomId(): string | undefined {
    const [circle] = container.querySelectorAll<SVGCircleElement>(".native-atom-hover, .native-atom-delete-hover");
    const owner = circle?.closest("[data-object-chrome], [data-object-id]");
    const objectId = owner?.getAttribute("data-object-chrome") ?? owner?.getAttribute("data-object-id");
    if (!circle || objectId !== molecule().id) return undefined;
    const center = {
      x: molecule().x + Number(circle.getAttribute("cx")),
      y: molecule().y + Number(circle.getAttribute("cy"))
    };
    return molecule().atoms.find((atom) => distance(atom, center) < 0.01)?.id;
  }

  function highlightedBondId(): string | undefined {
    const hovered = snapshot().hoveredNativeTarget as NativeMoleculeDeleteTarget | undefined;
    return container.querySelector(".native-bond-hover") && hovered?.kind === "bond" ? hovered.bondId : undefined;
  }

  it.each([
    ["OH", "H", 0],
    ["NH2", "2", 0],
    ["NMe3", "+", 1]
  ] as const)("the outer stroke of %s %s at 300%% uses the real hover and press route", async (element, text, charge) => {
    const initial = labeledMolecule(element, charge);
    await mount(documentWith(initial), 300);
    const atom = molecule().atoms.find((candidate) => candidate.id === "label")!;
    const glyph = letterInk(molecule()).find((candidate) => candidate.atomId === atom.id && candidate.text === text)!;
    const across = glyph.x + glyph.width / 2 < atom.x ? 0.02 : 0.98;
    const point = { x: glyph.x + glyph.width * across, y: glyph.y + glyph.height / 2 };
    const before = molecule();

    await pointer("pointermove", point);
    expect(highlightedAtomId()).toBe(atom.id);
    await click(point);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({
      kind: "atom", objectId: before.id, atomId: atom.id
    });
    expect(molecule().atoms).toEqual(before.atoms);
    expect(molecule().bonds).toEqual(before.bonds);
  });

  it.each(["C", "H"] as const)("Backspace over imported CONH's %s acts on the lit group, not its selected CH2 neighbor", async (text) => {
    await mount(conhWithSelectedNeighbor());
    const before = molecule();
    const group = before.atoms.find((atom) => atom.labelLiteral)!;
    const neighbor = before.atoms.find((atom) => atom.element === "C" && before.bonds.filter((bond) =>
      bond.fromAtomId === atom.id || bond.toAtomId === atom.id).length === 2)!;
    await click(neighbor);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: neighbor.id });

    const glyph = letterInk(molecule()).find((candidate) => candidate.atomId === group.id && candidate.text === text)!;
    const point = { x: glyph.x + glyph.width / 2, y: glyph.y + glyph.height / 2 };
    await pointer("pointermove", point);
    expect(highlightedAtomId()).toBe(group.id);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Backspace", bubbles: true, cancelable: true
    })));

    const after = molecule();
    expect(after.atoms.find((atom) => atom.id === neighbor.id)).toEqual(neighbor);
    expect(after.atoms.find((atom) => atom.id === "ch2-outer")).toBeDefined();
    const cleared = after.atoms.find((atom) => atom.id === group.id);
    expect(cleared?.element).toBe("C");
    expect(cleared?.labelLiteral).not.toBe(true);
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("Deleted atom label");
  });

  it("Space clears a Bond hover until the pointer moves, so Backspace changes nothing", async () => {
    await mount(documentWith(labeledMolecule("NH2")));
    await command("tool.bond");
    await pointer("pointermove", { x: 313, y: 305 });
    expect(highlightedAtomId()).toBe("label");
    const before = current();

    await key(" ");
    expect(snapshot().activeToolCommandId).toBe("tool.select");
    expect(snapshot().hoveredNativeTarget).toBeUndefined();
    expect(highlightedAtomId()).toBeUndefined();
    expect(highlightedBondId()).toBeUndefined();
    await key("Backspace");
    expect(current()).toEqual(before);

    await pointer("pointermove", { x: 313, y: 305 });
    expect(highlightedAtomId()).toBe("label");
    await key("Backspace");
    expect(molecule().atoms.find((atom) => atom.id === "label")?.element).toBe("C");
    expect(molecule().atoms.find((atom) => atom.id === "label")?.labelLiteral).not.toBe(true);
  });

  it("a toolbar tool change clears Select's letter target until the next pointer move", async () => {
    await mount(documentWith(labeledMolecule("NH2")));
    await pointer("pointermove", { x: 313, y: 305 });
    expect(highlightedAtomId()).toBe("label");
    const before = current();

    await command("tool.eraser");
    expect(snapshot().hoveredNativeTarget).toBeUndefined();
    expect(highlightedAtomId()).toBeUndefined();
    expect(highlightedBondId()).toBeUndefined();
    await key("Backspace");
    expect(current()).toEqual(before);

    await pointer("pointermove", { x: 278, y: 300 });
    expect(highlightedAtomId()).toBe("neighbor");
    await key("Backspace");
    expect(molecule().atoms.some((atom) => atom.id === "neighbor")).toBe(false);
  });

  it("opens the atom context menu from the lit 2", async () => {
    await mount(documentWith(labeledMolecule("NH2")));
    const point = { x: 313, y: 305 };
    await pointer("pointermove", point);
    expect(highlightedAtomId()).toBe("label");
    await act(async () => {
      elementAt(point).dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, button: 2, clientX: point.x, clientY: point.y
      }));
    });

    expect(container.querySelector('[role="menu"]')).toMatchObject({
      dataset: { contextObjectId: molecule().id, contextTargetKind: "atom" }
    });
  });

  it("right-click names the lit 2's atom, not a front-layer bond 7 px beside it", async () => {
    // A separate upright bond on a layer in front, its ends well clear of the point: hover and a left press rank the
    // whole page and give the nitrogen, so the menu must too.
    const upright: MoleculeObject = {
      ...labeledMolecule("C"), id: "front-bond", x: 300, y: 270, width: 40, height: 70,
      atoms: [{ id: "front-top", element: "C", formalCharge: 0, x: 320, y: 280 }, { id: "front-bottom", element: "C", formalCharge: 0, x: 320, y: 330 }],
      bonds: [{ id: "front-line", fromAtomId: "front-top", toAtomId: "front-bottom", order: "single" }]
    };
    const base = documentWith(labeledMolecule("NH2"));
    await mount({ ...base, pages: [{ ...base.pages[0]!, objects: [...base.pages[0]!.objects, upright] }] });
    const point = { x: 313, y: 305 };
    await pointer("pointermove", point);
    expect(highlightedAtomId()).toBe("label");
    expect(highlightedBondId()).toBeUndefined();
    // Nothing is selected, as in the report: the menu opens on what hover gave.
    expect(current().selection.objectIds).toEqual([]);
    await act(async () => {
      elementAt(point).dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, button: 2, clientX: point.x, clientY: point.y
      }));
    });

    expect(container.querySelector('[role="menu"]')).toMatchObject({
      dataset: { contextObjectId: "molecule-NH2", contextTargetKind: "atom" }
    });
  });

  it("right-click and hover name the same molecule part on a grid over the label and the bond in front of it", async () => {
    const upright: MoleculeObject = {
      ...labeledMolecule("C"), id: "front-bond", x: 300, y: 270, width: 40, height: 70,
      atoms: [{ id: "front-top", element: "C", formalCharge: 0, x: 320, y: 280 }, { id: "front-bottom", element: "C", formalCharge: 0, x: 320, y: 330 }],
      bonds: [{ id: "front-line", fromAtomId: "front-top", toAtomId: "front-bottom", order: "single" }]
    };
    const base = documentWith(nh2Chain());
    await mount({ ...base, pages: [{ ...base.pages[0]!, objects: [...base.pages[0]!.objects, upright] }] });
    let named = 0;
    for (let row = 0; row < 12; row += 1) {
      for (let column = 0; column < 16; column += 1) {
        const point = { x: 270 + column * 4, y: 285 + row * 3.5 };
        await pointer("pointermove", point);
        const hovered = snapshot().hoveredNativeTarget as { objectId: string; kind: string } | undefined;
        await act(async () => {
          elementAt(point).dispatchEvent(new MouseEvent("contextmenu", {
            bubbles: true, cancelable: true, button: 2, clientX: point.x, clientY: point.y
          }));
        });
        const menu = container.querySelector<HTMLElement>('[role="menu"]');
        const opened = menu?.dataset.contextObjectId === undefined ? undefined
          : { objectId: menu.dataset.contextObjectId, kind: menu.dataset.contextTargetKind };
        if (hovered) {
          named += 1;
          expect(opened, `point ${point.x}, ${point.y}`).toEqual({ objectId: hovered.objectId, kind: hovered.kind });
        }
        await key("Escape");
        // The menu selects what it opened on; the next point starts again with nothing selected.
        await click({ x: 60, y: 60 });
        expect(current().selection.objectIds).toEqual([]);
      }
    }
    expect(named).toBeGreaterThan(20);
  });

  it("adds the atom through a compact resize handle over its lit 2", async () => {
    await mount(documentWith(nh2Chain()));
    await click({ x: 299, y: 319 });
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: "lower" });
    const handle = container.querySelector(".object-resize-top-right");
    expect(handle).not.toBeNull();

    await click({ x: 313, y: 305 }, { shiftKey: true }, handle!);

    expect(snapshot().selectedNativeMoleculePart).toMatchObject({
      kind: "parts", atomIds: expect.arrayContaining(["lower", "label"])
    });
  });

  it("keeps hover and press on nitrogen inside a lone pair's transparent catcher", async () => {
    await mount(lonePairDocument());
    const nitrogen = molecule().atoms.find((atom) => atom.element === "N")!;
    const point = letterInk(molecule()).filter((glyph) => glyph.atomId === nitrogen.id)
      .map((glyph) => ({ x: glyph.x + glyph.width / 2, y: glyph.y + glyph.height / 2 }))
      .find((candidate) => elementAt(candidate).hasAttribute("data-electron-mark-hit-target"));
    expect(point).toBeDefined();

    await pointer("pointermove", point!);
    expect(highlightedAtomId()).toBe(nitrogen.id);
    await click(point!);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: nitrogen.id });
  });

  it("Delete removes a selected lone pair, not the atom under its grab area", async () => {
    await mount(lonePairDocument());
    const pair = mark();
    const nitrogen = molecule().atoms.find((atom) => atom.element === "N")!;
    const center = { x: pair.x + pair.width / 2, y: pair.y + pair.height / 2 };
    const grab = markGrabBounds();
    const boxes = nativeAtomLabelPressBoxes(molecule());
    const point = Array.from({ length: 201 * 201 }, (_, index) => ({
      x: grab.x + grab.width * (index % 201 + 0.5) / 201,
      y: grab.y + grab.height * (Math.floor(index / 201) + 0.5) / 201
    })).find((candidate) => atomLabelAtPoint(boxes, candidate)?.atomId === nitrogen.id &&
      distance(candidate, center) < distance(candidate, nitrogen));
    expect(point).toBeDefined();

    await pointer("pointermove", point!);
    await click(point!);
    expect(current().selection.objectIds).toEqual([pair.id]);
    await pointer("pointermove", point!);
    await key("Delete");

    expect(current().pages[0]!.objects.some((object) => object.id === pair.id)).toBe(false);
    expect(molecule().atoms.find((atom) => atom.id === nitrogen.id)).toEqual(nitrogen);
  });

  it("hover and press agree on a grid over a lone pair's grab area and the nitrogen label", async () => {
    await mount(lonePairDocument());
    const pair = mark();
    const nitrogen = molecule().atoms.find((atom) => atom.element === "N")!;
    const label = nativeAtomLabelPressBoxes(molecule()).labels.find((candidate) => candidate.atomId === nitrogen.id)!;
    const boxes = [markGrabBounds(), ...label.letters];
    const left = Math.min(...boxes.map((box) => box.x));
    const right = Math.max(...boxes.map((box) => box.x + box.width));
    const top = Math.min(...boxes.map((box) => box.y));
    const bottom = Math.max(...boxes.map((box) => box.y + box.height));
    let markPresses = 0;
    let atomPresses = 0;

    for (let row = 0; row < 25; row += 1) {
      for (let column = 0; column < 25; column += 1) {
        const point = { x: left + (right - left) * (column + 0.5) / 25, y: top + (bottom - top) * (row + 0.5) / 25 };
        if (!elementAt(point).hasAttribute("data-electron-mark-hit-target")) continue;
        await pointer("pointermove", point);
        const hovered = { atomId: highlightedAtomId(), bondId: highlightedBondId() };
        const hoveredTarget = snapshot().hoveredNativeTarget;
        await click(point);
        const selected = snapshot().selectedNativeMoleculePart as NativeMoleculeDeleteTarget | { kind: "parts" } | undefined;
        const pressed = current().selection.objectIds.includes(pair.id)
          ? { atomId: undefined, bondId: undefined }
          : selected?.kind === "atom" || selected?.kind === "bond"
            ? { atomId: selected.kind === "atom" ? selected.atomId : undefined, bondId: selected.kind === "bond" ? selected.bondId : undefined }
            : undefined;
        expect(pressed, `point ${column},${row}: ${JSON.stringify({ point, hoveredTarget, selected })}`).toEqual(hovered);
        if (current().selection.objectIds.includes(pair.id)) markPresses += 1;
        if (selected?.kind === "atom") atomPresses += 1;
      }
    }
    expect(markPresses).toBeGreaterThan(0);
    expect(atomPresses).toBeGreaterThan(0);
  });

  it("subtracts a selected atom by Alt-clicking its lit 2", async () => {
    await mount(documentWith(labeledMolecule("NH2")));
    await click({ x: 278, y: 300 });
    await click({ x: 300, y: 300 }, { shiftKey: true });
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({
      kind: "parts", atomIds: expect.arrayContaining(["neighbor", "label"])
    });

    await click({ x: 313, y: 305 }, { altKey: true });

    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: "neighbor" });
  });

  it("reports the active tool's real press target through the agent hit test", async () => {
    await mount(documentWith(labeledMolecule("NH2")));
    const point = { x: 313, y: 305 };
    expect(window.__CHEMDRAFT_AGENT__!.hitTest({ page: point }).target).toMatchObject({
      kind: "atom", objectId: molecule().id, atomId: "label"
    });
    await command("tool.eraser");
    expect(window.__CHEMDRAFT_AGENT__!.hitTest({ page: point }).target).toBeUndefined();
  });
});
