// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openChemDraftPayload } from "@chemdraft/cdx-compat";
import {
  applyPatch,
  ChemDraftSyntheticStylePreset,
  stylePresetToObjectStyle,
  type ChemDraftDocument,
  type MoleculeAtom,
  type MoleculeObject,
  type Point
} from "@chemdraft/chem-core";
import { inChainGroupFiles } from "../../../../packages/cdx-compat/src/labelEnds.testkit";
import { letterInk } from "../testSupport/letterInk";
import { MainWindow } from "../MainWindow";
import { createPhase4Document, normalizeCommittedDocument } from "../documentWorkflow";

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
    const object = current().pages[0]!.objects[0]!;
    if (object.type !== "molecule") throw new Error("Expected the molecule");
    return object;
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
    const targets = [...container.querySelectorAll(".native-atom-hit-target, .native-bond-hit-target")].reverse();
    return targets.find(catches) ?? page();
  }

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point) {
    const target = captured ?? elementAt(point);
    await act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: type === "pointermove" && !captured ? 0 : 1,
        clientX: point.x * scale,
        clientY: point.y * scale
      });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
    return target;
  }

  async function click(point: Point) {
    await pointer("pointerdown", point);
    await pointer("pointerup", point);
  }

  function highlightedAtomId(): string | undefined {
    const [circle] = container.querySelectorAll<SVGCircleElement>(".native-atom-hover");
    const owner = circle?.closest("[data-object-chrome], [data-object-id]");
    const objectId = owner?.getAttribute("data-object-chrome") ?? owner?.getAttribute("data-object-id");
    if (!circle || objectId !== molecule().id) return undefined;
    const center = {
      x: molecule().x + Number(circle.getAttribute("cx")),
      y: molecule().y + Number(circle.getAttribute("cy"))
    };
    return molecule().atoms.find((atom) => distance(atom, center) < 0.01)?.id;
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
});
