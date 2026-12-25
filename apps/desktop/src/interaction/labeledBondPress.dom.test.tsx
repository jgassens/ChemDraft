// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatches, type ChemDraftDocument, type MoleculeObject, type Point } from "@chemdraft/chem-core";
import { nativeAtomHitRadiusPx, nativeAtomLabelPressBoxes, planPageSvgRender, type PageSvgFragment } from "@chemdraft/layout-engine";
import { MainWindow } from "../MainWindow";
import {
  createPhase4Document,
  insertNativeSingleBondMolecule,
  normalizeCommittedDocument,
  selectDocumentObjects
} from "../documentWorkflow";
import { hitToleranceForScale, nativeMoleculeCanvasHoverTarget } from "./hitTest";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

function labeledBondDocument(element: "O" | "N"): ChemDraftDocument {
  const inserted = insertNativeSingleBondMolecule(createPhase4Document(`C-${element} press`), { x: 300, y: 300 });
  const molecule = inserted.pages[0].objects[0];
  if (molecule?.type !== "molecule") throw new Error("Expected a single-bond molecule");
  const labeled: MoleculeObject = {
    ...molecule,
    atoms: molecule.atoms.map((atom, index) => index === 1 ? { ...atom, element } : atom)
  };
  const changed = normalizeCommittedDocument(applyPatches(inserted, [{
    op: "updateObject",
    objectId: molecule.id,
    changes: labeled
  }]));
  return selectDocumentObjects(changed, changed.pages[0].id, []);
}

function isotopeDoubleBondDocument(): ChemDraftDocument {
  const document = labeledBondDocument("N");
  const molecule = document.pages[0].objects[0]!;
  if (molecule.type !== "molecule") throw new Error("Expected the C-N molecule");
  const changed: MoleculeObject = {
    ...molecule,
    atoms: molecule.atoms.map((atom, index) => index === 0 ? { ...atom, isotope: 13 } : atom),
    bonds: molecule.bonds.map((bond) => ({ ...bond, order: "double" }))
  };
  return normalizeCommittedDocument(applyPatches(document, [{
    op: "updateObject", objectId: molecule.id, changes: changed
  }]));
}

const distance = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y);

describe("Select presses on the visible bond beside a label", () => {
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
    const object = current().pages[0].objects[0];
    if (object?.type !== "molecule") throw new Error("Expected the molecule");
    return object;
  };

  async function mountDocument(initialDocument: ChemDraftDocument, percent = 100) {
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

  const mount = (element: "O" | "N", percent: number) => mountDocument(labeledBondDocument(element), percent);

  function elementAt(point: Point): Element {
    const number = (element: Element, name: string) => Number(element.getAttribute(name));
    const catches = (element: Element) => {
      if (element.tagName === "circle") {
        return distance(point, { x: number(element, "cx"), y: number(element, "cy") }) <= number(element, "r");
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
    const targets = [...container.querySelectorAll(".native-atom-hit-target, .native-bond-hit-target")].reverse();
    return targets.find(catches) ?? page();
  }

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point, target = captured ?? elementAt(point), detail = 1) {
    await act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        detail,
        buttons: type === "pointermove" && !captured ? 0 : 1,
        clientX: point.x * scale,
        clientY: point.y * scale
      });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
    return target;
  }

  async function click(point: Point, detail = 1) {
    const target = await pointer("pointerdown", point, undefined, detail);
    await pointer("pointerup", point, undefined, detail);
    return target;
  }

  function visibleBondPoint(fraction = 0.5, segment = "primary"): Point {
    const bondId = molecule().bonds[0]!.id;
    const pending: PageSvgFragment[] = [...planPageSvgRender(current().pages[0]!).fragments];
    for (let fragment; (fragment = pending.pop());) {
      if (fragment.kind !== "element") continue;
      pending.push(...fragment.children);
      if (fragment.attrs["data-bond-id"] !== bondId || fragment.attrs["data-bond-segment"] !== segment ||
          !String(fragment.attrs.class).split(" ").includes("native-bond-line")) continue;
      const from = { x: Number(fragment.attrs.x1), y: Number(fragment.attrs.y1) };
      const to = { x: Number(fragment.attrs.x2), y: Number(fragment.attrs.y2) };
      return { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction };
    }
    throw new Error(`Expected the bond's drawn ${segment} segment`);
  }

  function visibleBondPointClearOfAtoms(segment = "primary"): Point {
    for (let index = 0; index <= 1000; index += 1) {
      const point = visibleBondPoint(index / 1000, segment);
      if (molecule().atoms.every((atom) => distance(atom, point) > nativeAtomHitRadiusPx)) return point;
    }
    throw new Error(`Expected a point clear of atom circles on the drawn ${segment} segment`);
  }

  it.each([
    ["C-OH", () => labeledBondDocument("O"), "primary"],
    ["C-NH2", () => labeledBondDocument("N"), "primary"],
    ["13CH2=NH", isotopeDoubleBondDocument, "secondary"]
  ] as const)("a page press on the visible %s bond selects the bond", async (_name, make, segment) => {
    await mountDocument(make());
    const before = molecule();
    const point = visibleBondPointClearOfAtoms(segment);
    await pointer("pointermove", point);
    expect(container.querySelector(".native-bond-hover")).not.toBeNull();
    await click(point);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({
      objectId: before.id,
      kind: "bond",
      bondId: before.bonds[0]!.id
    });
    expect(molecule().atoms).toEqual(before.atoms);
    expect(molecule().bonds).toEqual(before.bonds);
  });

  it.each([
    ["O", 100],
    ["O", 300],
    ["N", 100],
    ["N", 300]
  ] as const)("selects the atom whose round target covers the drawn C-%s segment at %i%%", async (element, percent) => {
    await mount(element, percent);
    const before = molecule();
    const point = visibleBondPoint();
    expect(nativeMoleculeCanvasHoverTarget(current(), point, elementAt(point), hitToleranceForScale(scale), "all-runs")).toMatchObject({
      kind: "atom", atomId: before.atoms[0]!.id
    });
    await pointer("pointermove", point);
    expect(container.querySelector(".native-atom-hover")).not.toBeNull();
    await click(point);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({
      objectId: before.id,
      kind: "atom",
      atomId: before.atoms[0]!.id
    });
    expect(molecule().atoms).toEqual(before.atoms);
    expect(molecule().bonds).toEqual(before.bonds);
  });

  it("still selects the atom on its label letter and clears on empty space", async () => {
    await mount("O", 100);
    const object = molecule();
    const oxygen = object.atoms[1]!;
    const label = nativeAtomLabelPressBoxes(object).labels.find((candidate) => candidate.atomId === oxygen.id)!;
    const letter = label.letters.find((box) => distance(oxygen, { x: box.x + box.width / 2, y: box.y + box.height / 2 }) < 8)!;
    const point = { x: letter.x + letter.width / 2, y: letter.y + letter.height / 2 };
    expect(elementAt(point).getAttribute("data-atom-id")).toBe(oxygen.id);
    await click(point);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: oxygen.id });

    await click({ x: 40, y: 40 });
    expect(snapshot().selectedNativeMoleculePart).toBeUndefined();
    expect(current().selection.objectIds).toEqual([]);
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("No selection");
  });

  it("starts a selection box just outside the bond and clears the selected part with a click there", async () => {
    await mount("N", 100);
    const object = molecule();
    const bond = object.bonds[0]!;
    const from = object.atoms.find((atom) => atom.id === bond.fromAtomId)!;
    const to = object.atoms.find((atom) => atom.id === bond.toAtomId)!;
    const length = distance(from, to);
    const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    const outside = { x: middle.x - (to.y - from.y) / length * 12, y: middle.y + (to.x - from.x) / length * 12 };
    expect(nativeMoleculeCanvasHoverTarget(current(), outside, elementAt(outside), hitToleranceForScale(scale), "all-runs")).toBeUndefined();

    await pointer("pointerdown", outside);
    await pointer("pointermove", { x: outside.x + 20, y: outside.y + 20 });
    expect(container.querySelector(".selection-marquee")).not.toBeNull();
    await pointer("pointerup", { x: outside.x + 20, y: outside.y + 20 });

    await click(visibleBondPoint());
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: object.atoms[0]!.id });
    await click(outside);
    expect(snapshot().selectedNativeMoleculePart).toBeUndefined();
    expect(current().selection.objectIds).toEqual([]);
  });

  it("selects the whole molecule when the two presses land on opposite halves of its bond", async () => {
    await mount("N", 100);
    const object = molecule();
    const first = visibleBondPoint(0.45);
    const second = visibleBondPoint(0.55);
    expect(nativeMoleculeCanvasHoverTarget(current(), first, elementAt(first), hitToleranceForScale(scale), "all-runs")).toMatchObject({
      kind: "atom", atomId: object.atoms[0]!.id
    });
    await click(first);
    expect(snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "atom", atomId: object.atoms[0]!.id });
    expect(nativeMoleculeCanvasHoverTarget(current(), second, elementAt(second), hitToleranceForScale(scale), "all-runs")).toMatchObject({
      kind: "atom", atomId: object.atoms[0]!.id
    });
    await click(second, 2);
    expect(current().selection.objectIds).toEqual([object.id]);
    expect(snapshot().selectedNativeMoleculePart).toBeUndefined();
    expect(container.querySelector("[data-status-message]")?.textContent).toBe("Selected molecule");
  });
});
