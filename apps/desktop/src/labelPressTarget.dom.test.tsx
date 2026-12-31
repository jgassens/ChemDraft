// @vitest-environment jsdom
// A press on the letters of an atom's label is a press on that atom for every tool that draws from one: bonds,
// chains and rings. These go through the page's and the objects' own pointer handlers. jsdom has no hit testing
// and no pointer capture, so `elementAt` routes a press as the browser does (a drawn label takes no pointer
// events: beyond the atom's 8 px circle and the bonds' catchers a press on it reaches the page), and what a
// gesture captured receives its moves and its release.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import { STORED_MODEL_HIT_SCREEN_PX } from "@chemdraft/document-workflow-core";
import {
  Acs1996StylePreset, applyPatch, ChemDraftSyntheticStylePreset, DocumentStylePreset, RscJournalStylePreset, SketchStylePreset, stylePresetToObjectStyle,
  type ChemDraftDocument, type ChemDraftStylePreset, type DocumentObject, type MoleculeObject, type Point
} from "@chemdraft/chem-core";
import {
  atomLabelAtPoint, atomLabelInkBoxes, atomLabelRunAdvance, atomLabelRunClipShapes, nativeAtomHitRadiusPx, nativeAtomLabelChargeHitBoxes,
  nativeAtomLabelPressBoxes, planMoleculeAtomLabels
} from "@chemdraft/layout-engine";
import { nativeMoleculeHitFromPointerTarget } from "./interaction/hitTest";
import { MainWindow } from "./MainWindow";
import * as workflow from "./documentWorkflow";
import {
  applyChargeToolAtNativeAtom, applyChargeToolAtPoint, commitNativeAtomLabelTarget, createPhase4Document, getSelectedMolecule,
  groupSelectedDocumentObjects, insertSmilesMolecule, normalizeCommittedDocument, previewNativeMoleculeFreeformBondGrowth, selectDocumentObjects
} from "./documentWorkflow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const molecules = (document: ChemDraftDocument) =>
  document.pages[0].objects.filter((object): object is MoleculeObject => object.type === "molecule");
const gap = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y);
const plus = (point: Point, x: number, y: number): Point => ({ x: point.x + x, y: point.y + y });

/** The drawing of `smiles` as a paste makes it, centered at `at`, selected. */
function pasted(smiles: string, at: Point = { x: 300, y: 300 }, document = createPhase4Document("Label press")): ChemDraftDocument {
  return normalizeCommittedDocument(insertSmilesMolecule(document, at, oclAdapter.depictSmiles2D(smiles), smiles));
}

/** Its first atom typed as `label` over the pasted drawing's `element` atom, on the page of `onto` if there is one. */
function typed(smiles: string, element: string, label: string, onto?: ChemDraftDocument): ChemDraftDocument {
  const document = pasted(smiles, undefined, onto);
  const molecule = getSelectedMolecule(document)!;
  const atom = molecule.atoms.find((candidate) => candidate.element === element)!;
  const result = commitNativeAtomLabelTarget(document, { objectId: molecule.id, kind: "atom", atomId: atom.id, distanceToPointer: 0 }, label, { literal: true });
  expect(result.refusal).toBeUndefined();
  return normalizeCommittedDocument(result.document);
}

function change(document: ChemDraftDocument, objectId: string, changes: Partial<DocumentObject>): ChemDraftDocument {
  return normalizeCommittedDocument(applyPatch(document, { op: "updateObject", objectId, changes: changes as never }));
}

/** `document` with its selected molecule's atoms moved to exactly these points, in atom order. */
function drawnAt(document: ChemDraftDocument, points: ReadonlyArray<readonly [number, number]>): ChemDraftDocument {
  const molecule = getSelectedMolecule(document)!;
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  const x = Math.min(...xs) - 20, y = Math.min(...ys) - 20;
  return change(document, molecule.id, {
    x, y, width: Math.max(...xs) + 20 - x, height: Math.max(...ys) + 20 - y,
    atoms: molecule.atoms.map((atom, index) => ({ ...atom, x: points[index]![0], y: points[index]![1] }))
  } as Partial<MoleculeObject>);
}

const middleOf = (molecule: MoleculeObject, bondId = molecule.bonds[0]!.id): Point => {
  const bond = molecule.bonds.find((candidate) => candidate.id === bondId)!;
  const [from, to] = [bond.fromAtomId, bond.toAtomId].map((id) => molecule.atoms.find((atom) => atom.id === id)!);
  return { x: (from!.x + to!.x) / 2, y: (from!.y + to!.y) / 2 };
};

interface Box { left: number; right: number; top: number; bottom: number }
const inBox = ({ left, right, top, bottom }: Box, { x, y }: Point) => x >= left && x <= right && y >= top && y <= bottom;

/**
 * The label on the molecule's one labeled atom (or the one drawn as `label`): the box of each run it draws, the sign's
 * as it is hit; those boxes down to the bottom of the capitals only; the space from the first to the last; and the box
 * round them all.
 */
function labelOf(molecule: MoleculeObject, label?: string) {
  const plan = planMoleculeAtomLabels(molecule).find((candidate) => !label || candidate.label === label)!;
  const ink = atomLabelInkBoxes(plan), sign = plan.layout.chargeHitBounds;
  const runs = (sign ? [...ink.slice(0, -1), sign] : ink).map(({ x, y, width, height }): Box => ({
    left: plan.anchor.x + x, right: plan.anchor.x + x + width, top: plan.anchor.y + y, bottom: plan.anchor.y + y + height
  }));
  // 0.03 em below the baseline, which is 0.35 em below the run: a bracket hangs lower, and beside it that is space.
  const letters = runs.map((run, index) => plan.layout.runs[index]!.script === "normal"
    ? { ...run, bottom: Math.min(run.bottom, plan.anchor.y + plan.layout.runs[index]!.y + 0.38 * plan.fontSizePx) } : run);
  const line = runs.filter((_, index) => plan.layout.runs[index]!.script === "normal");
  // A sign that stands off its letters, clear of a bond, does not end their line.
  const last = sign && runs.length > 1 && runs.at(-1)!.left - runs.at(-2)!.right >= plan.fontSizePx * 0.1 ? runs.at(-2)! : runs.at(-1)!;
  const between: Box = { left: runs[0]!.right, right: last.left, top: Math.min(...line.map((run) => run.top)), bottom: Math.max(...line.map((run) => run.bottom)) };
  return {
    label: plan.label, atom: plan.atom, runs, letters, between,
    left: Math.min(...runs.map((run) => run.left)), right: Math.max(...runs.map((run) => run.right)),
    top: Math.min(...runs.map((run) => run.top)), bottom: Math.max(...runs.map((run) => run.bottom))
  };
}

/** Points on every run of the label, high and low, beyond the atom's round target and the middle of its bond. */
function letterPoints(molecule: MoleculeObject, label?: string): Point[] {
  const { atom, runs } = labelOf(molecule, label);
  const middles = molecule.bonds.map((bond) => middleOf(molecule, bond.id));
  const points = runs.flatMap(({ left, right, top, bottom }) => [0.1, 0.5, 0.9].flatMap((along) => [0.1, 0.9].map((down) =>
    ({ x: left + (right - left) * along, y: top + (bottom - top) * down }))));
  return points.filter((point) => gap(point, atom) >= 9 && middles.every((middle) => gap(point, middle) > 3));
}

/** A page with one molecule for each entry, back to front: its SMILES (or the page it is drawn on) and where its atoms are. */
const drawing = (...entries: ReadonlyArray<readonly [make: string | ChemDraftDocument, ...points: Array<readonly [number, number]>]>) =>
  entries.reduce<ChemDraftDocument | undefined>((document, [make, ...points]) =>
    drawnAt(typeof make === "string" ? pasted(make, { x: 100, y: 100 }, document) : make, points), undefined)!;

/** An NH2 at (300, 300) with a bond of its own chain passing under the 2: a point on the 2, on that bond's catcher and off its middle. */
function bondUnderLetters() {
  const document = drawnAt(pasted("NCCC"), [[300, 300], [289, 281], [313, 281], [313, 319]]);
  const [molecule] = molecules(document);
  const point = { x: 312, y: 305 };
  const { atom, runs } = labelOf(molecule!, "NH2");
  const bond = molecule!.bonds[2]!;
  expect(inBox(runs[1]!, point)).toBe(true);
  expect(gap(point, atom)).toBeGreaterThan(nativeAtomHitRadiusPx);
  expect(gap(point, middleOf(molecule!, bond.id))).toBeGreaterThan(3);
  return { document, molecule: molecule!, atom, bond, point };
}

/**
 * ONC drawn in a 30 px label font, so that the letters of its O and of its N meet over the middle of the bond between
 * them. At the usual size the N stands on its atom with its H beside or on a line of its own (`hydrogenSideAnchor`),
 * and no label of that bond reaches the 11 px to its middle any more.
 */
function labelsMeetOverBond(): ChemDraftDocument {
  const document = pasted("ONC");
  const [molecule] = molecules(document);
  return change(document, molecule!.id, { style: { ...molecule!.style, atomLabelFontSizePx: 30 } } as Partial<MoleculeObject>);
}

describe("a press on a label's letters", () => {
  let root: Root;
  let container: HTMLDivElement;
  let captured: Element | undefined;
  let scale = 1;
  let origin: Point = { x: 0, y: 0 };
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;
  let descriptors: Array<PropertyDescriptor | undefined>;

  beforeEach(() => {
    captured = undefined;
    scale = 1;
    origin = { x: 0, y: 0 };
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0));
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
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

  afterEach(() => {
    act(() => root.unmount());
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

  const current = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const undoable = () => container.querySelector('[data-can-undo="true"]') !== null;
  const command = (id: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
  const page = () => container.querySelector<HTMLElement>(".page")!;

  let mounts = 0;
  async function mount(tool: string, initialDocument: ChemDraftDocument, percent = 100) {
    captured = undefined;
    scale = 1;
    await act(async () => root.render(createElement(MainWindow, {
      key: `mount-${++mounts}`, initialDocument, initialActiveToolCommandId: tool, initialCrosshairsVisible: false,
      initialRulersVisible: false, initialPaletteMode: "hidden", nativePalette: true
    })));
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => ({ x: origin.x, y: origin.y, left: origin.x, top: origin.y, right: origin.x + 792 * scale,
        bottom: origin.y + 612 * scale, width: 792 * scale, height: 612 * scale, toJSON: () => ({}) });
    }
    if (percent !== 100) {
      await command(`view.zoomPercent.${percent}`);
      scale = percent / 100;
    }
  }

  /** The element the browser gives a press at `point`: a mark's grab area, an atom's or a bond's catcher, else the page. */
  function elementAt(point: Point): Element {
    const number = (element: Element, name: string) => Number(element.getAttribute(name));
    const inside = (element: Element) => {
      const x = number(element, "x"), y = number(element, "y");
      return point.x >= x && point.x <= x + number(element, "width") && point.y >= y && point.y <= y + number(element, "height");
    };
    const catches = (element: Element) => {
      if (element.tagName === "circle") return gap(point, { x: number(element, "cx"), y: number(element, "cy") }) <= number(element, "r");
      if (element.tagName === "rect") return inside(element);
      // A bond's catcher is a stroke with flat ends: it reaches to its sides only, never past the line it lies on.
      const from = { x: number(element, "x1"), y: number(element, "y1") }, to = { x: number(element, "x2"), y: number(element, "y2") };
      const along = ((point.x - from.x) * (to.x - from.x) + (point.y - from.y) * (to.y - from.y)) / gap(from, to) ** 2;
      return along >= 0 && along <= 1 &&
        gap(point, { x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along }) <= 10 / scale;
    };
    const targets = [...container.querySelectorAll(
      "[data-electron-mark-hit-target], .native-atom-hit-target, .native-bond-hit-target"
    )].reverse();
    return targets.find(catches) ?? page();
  }

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point, altKey = false) {
    const target = captured ?? elementAt(point);
    await act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointermove" && !captured ? 0 : 1,
        clientX: origin.x + point.x * scale, clientY: origin.y + point.y * scale, altKey });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
    return target;
  }

  const hover = (point: Point) => pointer("pointermove", point);
  async function click(point: Point) {
    const target = await pointer("pointerdown", point);
    await pointer("pointerup", point);
    return target;
  }
  const drag = (from: Point, ...path: Point[]) => dragHolding(false, from, ...path);
  async function dragHolding(altKey: boolean, from: Point, ...path: Point[]) {
    await pointer("pointerdown", from, altKey);
    for (const point of path) await pointer("pointermove", point, altKey);
    const shown = {
      line: container.querySelector(".native-bond-freeform-line")?.outerHTML,
      newAtom: container.querySelector(".native-freeform-endpoint") !== null,
      atoms: molecules(current()).map((molecule) => molecule.atoms.length),
      page: molecules(current())
    };
    await pointer("pointerup", path.at(-1)!, altKey);
    return shown;
  }

  /** The atom ringed on the canvas as the one a press would start from, and whether a bond is lit instead. */
  const highlight = () => {
    const [circle] = container.querySelectorAll<SVGCircleElement>(".native-atom-hover");
    const wrapper = circle?.closest("[data-object-chrome], [data-object-id]");
    const objectId = wrapper?.getAttribute("data-object-chrome") ?? wrapper?.getAttribute("data-object-id");
    const molecule = molecules(current()).find((candidate) => candidate.id === objectId);
    const atom = circle && molecule?.atoms.find((candidate) =>
      gap(candidate, plus(molecule, Number(circle.getAttribute("cx")), Number(circle.getAttribute("cy")))) < 0.01);
    return { atomId: atom?.id, bond: container.querySelector(".native-bond-hover") !== null };
  };

  /** One gesture adds to the one molecule, as one undo entry. */
  async function expectOneStep(before: MoleculeObject[], formula: string, name: string) {
    const after = molecules(current());
    expect(after, name).toHaveLength(before.length);
    expect(after[0]!.chemistry?.formula, name).toBe(formula);
    expect(after[0]!.structure, name).not.toContain(".");
    expect(undoable(), name).toBe(true);
    await command("edit.undo");
    expect(molecules(current()), name).toEqual(before);
    expect(undoable(), name).toBe(false);
    await command("edit.redo");
    expect(molecules(current()), name).toEqual(after);
    return after;
  }

  const amine = "C/C=C/CN";

  describe("with a bond tool", () => {
    it.each([
      ["NH2", () => pasted("NC/C=C/C"), "C5H11N"],
      ["H2N", () => pasted(amine), "C5H11N"],
      ["CH3", () => typed("OCC", "O", "CH3"), "C4H11"],
      ["SO3H", () => typed("OCC", "O", "SO3H"), "C3H9O3S"],
      ["CO2CH2CH3", () => typed("OCC", "O", "CO2CH2CH3"), "C6H13O2"]
    ])("a click anywhere on %s adds to its atom", async (label, make, formula) => {
      const document = make();
      const [molecule] = molecules(document);
      const { atom } = labelOf(molecule!, label);
      const points = letterPoints(molecule!, label);
      expect(points.length).toBeGreaterThan(8);
      for (const point of points) {
        const name = `${label} at ${point.x - atom.x}, ${point.y - atom.y}`;
        // What the same click in the same direction gives inside the atom's circle.
        const toward = 4 / gap(point, atom);
        await mount("tool.bond", document);
        await click(plus(atom, (point.x - atom.x) * toward, (point.y - atom.y) * toward));
        const onAtom = molecules(current());
        expect(onAtom[0]!.chemistry?.formula, name).toBe(formula);

        await mount("tool.bond", document);
        const before = molecules(current());
        // The letters lie clear of every catcher: their press reaches the page.
        expect(await click(point), name).toBe(page());
        const [after] = await expectOneStep(before, formula, name);
        expect([after], name).toEqual(onAtom);
        expect(after!.atoms, name).toHaveLength(molecule!.atoms.length + 1);
        const added = after!.bonds.at(-1)!;
        expect([added.fromAtomId, added.toAtomId], name).toEqual([atom.id, after!.atoms.at(-1)!.id]);
      }
    });

    it("letters on a bond's catcher, off its middle, are their atom's too", async () => {
      const { document, molecule, atom, point } = bondUnderLetters();
      await mount("tool.bond", document);
      await hover(point);
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      expect((await click(point)).getAttribute("class")).toBe("native-bond-hit-target");
      const [after] = molecules(current());
      expect(after!.bonds.slice(0, -1)).toEqual(molecule.bonds);
      expect(after!.bonds.at(-1)!.fromAtomId).toBe(atom.id);
    });

    it.each([
      ["tool.doubleBond", "double"], ["tool.tripleBond", "triple"], ["tool.wedgeBond", "single"], ["tool.hashedBond", "single"],
      ["tool.wavyBond", "single"], ["tool.dashedBond", "single"], ["tool.boldBond", "single"], ["tool.doubleBond:either", "double"],
      ["tool.doubleBond:dashed", "double"]
    ])("%s: the same", async (tool, order) => {
      const document = pasted(amine);
      const [molecule] = molecules(document);
      const { atom, left } = labelOf(molecule!);
      await mount(tool, document);
      const before = molecules(current());
      await click({ x: left + 3, y: atom.y });
      const after = molecules(current());
      expect(after).toHaveLength(1);
      expect(after[0]!.atoms).toHaveLength(6);
      expect(after[0]!.bonds.at(-1)).toMatchObject({ fromAtomId: atom.id, order });
      await command("edit.undo");
      expect(molecules(current())).toEqual(before);
      expect(undoable()).toBe(false);
    });

    it("a drag begun there draws the bond a drag from the atom's center draws, and shows it first", async () => {
      const document = pasted(amine);
      const [molecule] = molecules(document);
      const { atom, left, bottom } = labelOf(molecule!);
      for (const from of [{ x: left + 2, y: atom.y }, { x: left + 14, y: bottom - 1 }]) {
        for (const to of [plus(atom, -12, 24), plus(atom, 3, 26), plus(atom, -26, -10), plus(atom, -50, 40)]) {
          const name = `from ${from.x - atom.x} to ${to.x - atom.x}, ${to.y - atom.y}`;
          await mount("tool.bond", document);
          const before = molecules(current());
          const path = [plus(from, (to.x - from.x) / 2, (to.y - from.y) / 2), to];
          const shown = await drag(from, ...path);
          expect(shown.line, name).toBeDefined();
          const after = await expectOneStep(before, "C5H11N", name);
          await mount("tool.bond", document);
          expect((await drag(atom, ...path)).line, name).toBe(shown.line);
          expect(molecules(current()), name).toEqual(after);
        }
      }
    });

    it("a click whose release slips off the letters still adds to the atom", async () => {
      const document = pasted(amine);
      const [molecule] = molecules(document);
      const { atom, left } = labelOf(molecule!);
      await mount("tool.bond", document);
      const before = molecules(current());
      await pointer("pointerdown", { x: left + 1, y: atom.y });
      await pointer("pointermove", { x: left - 3, y: atom.y });
      expect(highlight().atomId).toBe(atom.id);
      await pointer("pointerup", { x: left - 3, y: atom.y });
      await expectOneStep(before, "C5H11N", "slipped");
    });

    it("the same at any zoom, on a scrolled page, for a moved molecule, selected or not", async () => {
      const base = pasted(amine);
      const [drawn] = molecules(base);
      const moved = change(base, drawn!.id, {
        x: drawn!.x + 111.3, y: drawn!.y - 60.7, atoms: drawn!.atoms.map((atom) => ({ ...atom, x: atom.x + 111.3, y: atom.y - 60.7 }))
      } as Partial<MoleculeObject>);
      for (const document of [base, moved, selectDocumentObjects(moved, moved.pages[0].id, [])]) {
        const [molecule] = molecules(document);
        const { atom, left } = labelOf(molecule!);
        for (const percent of [100, 400, 50]) {
          await mount("tool.bond", document, percent);
          origin = { x: -37, y: 23 };
          const before = molecules(current());
          const name = `${percent}% at ${atom.x}`;
          await hover({ x: left + 2, y: atom.y });
          expect(highlight(), name).toEqual({ atomId: atom.id, bond: false });
          await click({ x: left + 2, y: atom.y });
          await expectOneStep(before, "C5H11N", name);
        }
      }
    });

    it("a little outside the letters the press stays a new bond on the page, and nothing is highlighted", async () => {
      const document = pasted(amine);
      const [molecule] = molecules(document);
      const { atom, left, top, bottom } = labelOf(molecule!);
      for (const point of [{ x: left - 2, y: atom.y }, { x: left + 5, y: top - 2 }, { x: left + 5, y: bottom + 2 }]) {
        await mount("tool.bond", document);
        await hover(point);
        expect(highlight()).toEqual({ atomId: undefined, bond: false });
        await click(point);
        expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([5, 2]);
      }
    });

    it("an atom's circle comes before another's letters, and letters before a bond", async () => {
      const document = pasted(amine);
      const [molecule] = molecules(document);
      const { atom, left } = labelOf(molecule!);
      const point = { x: left + 4, y: atom.y };
      // A carbon of another molecule within its circle of the point, though the letters are nearer the nitrogen's.
      const beside = pasted("CC", { x: 100, y: 100 }, document);
      const other = molecules(beside)[1]!;
      const placed = (first: Point, second: Point) => change(beside, other.id, {
        atoms: other.atoms.map((candidate, index) => ({ ...candidate, ...[first, second][index]! }))
      } as Partial<MoleculeObject>);
      await mount("tool.bond", placed(plus(point, -4, 4), plus(point, -4, 26)));
      await hover(point);
      expect(highlight()).toEqual({ atomId: other.atoms[0]!.id, bond: false });
      await click(point);
      expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([5, 3]);
      // Its bond right under the point: the letters win.
      await mount("tool.bond", placed(plus(point, -1, -12), plus(point, -1, 12)));
      await hover(point);
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      await click(point);
      expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([6, 2]);
      expect(molecules(current())[1]!.bonds[0]!.order).toBe("single");
    });

    it("the middle of a bond that two labels cover stays the bond's, for its order and for a ring", async () => {
      const document = labelsMeetOverBond();
      const [molecule] = molecules(document);
      const oxygen = labelOf(molecule!, "OH"), nitrogen = labelOf(molecule!, "NH");
      const middle = { x: (oxygen.atom.x + nitrogen.atom.x) / 2, y: (oxygen.atom.y + nitrogen.atom.y) / 2 };
      // The two labels meet there, and the bond between them shows no more than a hair of its line.
      for (const { left, right, top, bottom } of [oxygen, nitrogen]) {
        expect(middle.x).toBeGreaterThan(left - 0.5); expect(middle.x).toBeLessThan(right + 0.5);
        expect(middle.y).toBeGreaterThan(top - 0.5); expect(middle.y).toBeLessThan(bottom + 0.5);
      }
      for (const point of [middle, plus(middle, 1.5, 0), plus(middle, 0, -1.5)]) {
        await mount("tool.bond", document);
        await hover(point);
        expect(highlight()).toEqual({ atomId: undefined, bond: true });
        await click(point);
        expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([3]);
        expect(molecules(current())[0]!.bonds.map((bond) => bond.order).sort()).toEqual(["double", "single"]);
      }
      await mount("tool.cyclohexane", document);
      await hover(middle);
      expect(highlight()).toEqual({ atomId: undefined, bond: true });
      // The far letters of both are their atoms' as ever.
      for (const { atom, point } of [
        { atom: oxygen.atom, point: { x: oxygen.right - 1, y: oxygen.atom.y } },
        { atom: nitrogen.atom, point: { x: nitrogen.left + 1, y: nitrogen.atom.y } }
      ]) {
        await mount("tool.bond", document);
        await hover(point);
        expect(highlight()).toEqual({ atomId: atom.id, bond: false });
        await click(point);
        expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([4]);
      }
    });

    it("where two molecules' labels overlap, the atom whose center is nearer", async () => {
      const document = pasted(amine);
      const [molecule] = molecules(document);
      const { atom, left } = labelOf(molecule!);
      const beside = pasted("NC/C=C/C", { x: 100, y: 100 }, document);
      const other = molecules(beside)[1]!;
      const otherLabel = labelOf(other);
      // Its NH2 set to the left, ending over the H2N's first letters.
      const shift = { x: left + 8 - otherLabel.right, y: atom.y - otherLabel.atom.y };
      const crowded = change(beside, other.id, {
        x: other.x + shift.x, y: other.y + shift.y, atoms: other.atoms.map((candidate) => ({ ...candidate, ...plus(candidate, shift.x, shift.y) }))
      } as Partial<MoleculeObject>);
      const middle = (atom.x + otherLabel.atom.x + shift.x) / 2;
      for (const [x, grown] of [[middle + 1, 0], [middle - 1, 1]] as const) {
        await mount("tool.bond", crowded);
        await click({ x, y: atom.y + 4 });
        expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual(grown === 0 ? [6, 5] : [5, 6]);
      }
    });

    it("the sign of a charged label is its atom too, highlighted and pressed", async () => {
      const document = pasted("C[N+](C)(C)C");
      const [molecule] = molecules(document);
      const { atom, label } = labelOf(molecule!);
      expect(label).toBe("N+");
      await mount("tool.bond", document);
      const sign = [...container.querySelectorAll("rect.native-atom-hit-target")][0]!;
      const point = { x: Number(sign.getAttribute("x")) + Number(sign.getAttribute("width")) - 1, y: Number(sign.getAttribute("y")) + 5 };
      expect(gap(point, atom)).toBeGreaterThan(nativeAtomHitRadiusPx);
      await hover(point);
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      await click(point);
      expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([6]);
    });

    it("letters inside a lone pair's empty grab area are pressed through it", async () => {
      const plain = pasted(amine);
      const [molecule] = molecules(plain);
      const { atom } = labelOf(molecule!);
      const document = applyChargeToolAtNativeAtom(plain, { kind: "lone-pair" }, { objectId: molecule!.id, kind: "atom", atomId: atom.id, distanceToPointer: 0 });
      await mount("tool.bond", document);
      const point = letterPoints(molecule!).find((candidate) => elementAt(candidate).hasAttribute("data-electron-mark-hit-target"))!;
      expect(point).toBeDefined();
      await hover(point);
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      await click(point);
      expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([6]);
    });
  });

  describe("with a chain tool", () => {
    it.each(["tool.chain", "tool.chainFlexible"])("%s: a click and a drag grow the chain from the atom", async (tool) => {
      // The label on the right: a clicked chain runs to the right, clear of the bond there is.
      const document = pasted("NC/C=C/C");
      const [molecule] = molecules(document);
      const { atom, right, bottom } = labelOf(molecule!);
      for (const from of [{ x: right - 1, y: bottom - 6 }, { x: right - 3, y: bottom - 1 }]) {
        await mount(tool, document);
        const before = molecules(current());
        await hover(from);
        expect(highlight()).toEqual({ atomId: atom.id, bond: false });
        await click(from);
        const [clicked] = await expectOneStep(before, "C5H11N", "click");
        expect(clicked!.bonds.at(-1)!.fromAtomId).toBe(atom.id);

        await mount(tool, document);
        const shown = await drag(from, plus(from, 4, 20), plus(from, 8, 45), plus(from, 12, 70));
        const [dragged] = molecules(current());
        expect(shown.atoms).toEqual([dragged!.atoms.length]);
        expect(dragged!.atoms.length).toBeGreaterThan(molecule!.atoms.length + 2);
        expect(dragged!.bonds[molecule!.bonds.length]!.fromAtomId).toBe(atom.id);
        const carbons = dragged!.atoms.length - 1;
        await expectOneStep(before, `C${carbons}H${2 * carbons + 1}N`, "drag");
      }
    });

    it("tool.chainFlexible: the first pixels of a drag off the end of a long label draw one segment", async () => {
      const document = typed("OCC", "O", "CO2CH2CH3");
      const [molecule] = molecules(document);
      const { bottom, right } = labelOf(molecule!);
      const from = { x: right - 2, y: bottom - 4 };
      await mount("tool.chainFlexible", document);
      await drag(from, plus(from, 0, 6));
      expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([molecule!.atoms.length + 1]);
    });
  });

  describe("with a ring tool", () => {
    it.each(["tool.benzene", "tool.cyclohexane", "tool.chairCyclohexaneA"])("%s: the ring shown is the ring placed, on the atom", async (tool) => {
      const document = pasted(amine);
      const [molecule] = molecules(document);
      const { atom, left, right, top, bottom } = labelOf(molecule!);
      await mount(tool, document);
      await click(atom);
      const [onAtom] = molecules(current());
      expect(onAtom!.atoms).toHaveLength(molecule!.atoms.length + 5);
      // The last point is on the N itself, over the end of its bond, where a ring would fuse beside the letters.
      for (const point of [{ x: left + 2, y: atom.y }, { x: left + 13, y: bottom - 1 }, { x: right, y: top + 2.5 }]) {
        await mount(tool, document);
        const before = molecules(current());
        await hover(point);
        expect(highlight()).toEqual({ atomId: atom.id, bond: false });
        const ghost = container.querySelector(".native-template-ghost-surface")?.innerHTML;
        expect(ghost).toBeTruthy();
        await click(point);
        expect(molecules(current())).toEqual([onAtom]);
        expect(status()).not.toContain("separately");
        await expectOneStep(before, onAtom!.chemistry!.formula!, tool);
        // Pressed with no move before it, the same.
        await mount(tool, document);
        await drag(point, plus(point, -10, 20));
        expect(molecules(current())).toEqual([onAtom]);
      }
    });

    it("a little outside the letters it is a separate ring, as before", async () => {
      const document = pasted(amine);
      const { atom, left } = labelOf(molecules(document)[0]!);
      await mount("tool.benzene", document);
      await click({ x: left - 2, y: atom.y });
      expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([5, 6]);
    });
  });

  // The atom highlighted at the press is the atom the bond, chain or ring starts from, and never another one near it.
  describe("the atom pressed is the atom drawn from", () => {
    const bondTools = ["tool.bond", "tool.doubleBond", "tool.wedgeBond"];
    const chainTools = ["tool.chain", "tool.chainFlexible"];
    /** The atoms of `before` that the gesture gave a bond. */
    const grownFrom = (before: MoleculeObject) => {
      const after = molecules(current()).find((candidate) => candidate.id === before.id)!;
      const old = new Set(before.atoms.map((atom) => atom.id));
      return [...new Set(after.bonds.slice(before.bonds.length).flatMap((bond) => [bond.fromAtomId, bond.toAtomId]))]
        .filter((id) => old.has(id));
    };

    it.each([...bondTools, ...chainTools, "tool.cyclohexane"])("%s: in a group, on the letters and on the atom, the group selected or not", async (tool) => {
      // A clicked chain runs to the right: the label is on the right of its bond for one.
      const both = pasted("CC", { x: 300, y: 380 }, pasted(chainTools.includes(tool) ? "NC/C=C/C" : amine));
      const ids = molecules(both).map((molecule) => molecule.id);
      const grouped = groupSelectedDocumentObjects(selectDocumentObjects(both, both.pages[0].id, ids));
      const groupOf = (document: ChemDraftDocument) => document.pages[0].objects.find((object) => object.type === "group");
      const group = groupOf(grouped)!;
      expect(grouped.selection.objectIds).toEqual([group.id]);
      const [molecule] = molecules(grouped);
      const { atom, left, right } = labelOf(molecule!);
      const outerH = { x: chainTools.includes(tool) ? right - 7 : left + 2, y: atom.y };
      for (const document of [grouped, selectDocumentObjects(grouped, grouped.pages[0].id, [])]) {
        for (const point of [outerH, { x: atom.x, y: atom.y }]) {
          const name = `${document.selection.objectIds.length} selected, at ${point.x - atom.x}`;
          await mount(tool, document);
          const before = molecules(current());
          await hover(point);
          expect(highlight(), name).toEqual({ atomId: atom.id, bond: false });
          await click(point);
          expect(molecules(current()).map((candidate) => candidate.id), name).toEqual(ids);
          expect(grownFrom(molecule!), name).toEqual([atom.id]);
          expect(molecules(current())[1], name).toEqual(before[1]);
          expect(groupOf(current()), name).toMatchObject({ id: group.id, childObjectIds: ids });
          await command("edit.undo");
          expect(molecules(current()), name).toEqual(before);
          expect(groupOf(current()), name).toEqual(group);
          expect(undoable(), name).toBe(false);
        }
      }
    });

    it("an atom's circle comes before the letters over it, also for a ring over that atom's bond", async () => {
      // Both bonds of the N leave to the left, so that its NH stays centered and its letters reach out over the first carbon's circle.
      const document = drawnAt(pasted("CNC"), [[283, 300], [300, 300], [289, 281]]);
      const [molecule] = molecules(document);
      for (const tool of ["tool.cyclohexane", "tool.benzene", "tool.chairCyclohexaneA", "tool.bond", "tool.chain"]) {
        await mount(tool, document, 400);
        await hover({ x: 290, y: 300 });
        expect(highlight(), tool).toEqual({ atomId: molecule!.atoms[0]!.id, bond: false });
        await click({ x: 290, y: 300 });
        expect(molecules(current()), tool).toHaveLength(1);
        expect(grownFrom(molecule!), tool).toEqual([molecule!.atoms[0]!.id]);
      }
    });

    it("an atom's circle comes before the letters over it, whatever bond of another molecule is nearer", async () => {
      const base = pasted(amine);
      const { atom, left } = labelOf(molecules(base)[0]!);
      const point = { x: left + 3, y: atom.y };
      // A bond passes right under the point, both its atoms out of reach; a carbon of a third molecule is 6 px away.
      const crossed = drawnAt(pasted("CC", { x: 100, y: 100 }, base), [[point.x, point.y - 11], [point.x, point.y + 11]]);
      const document = drawnAt(pasted("CC", { x: 100, y: 200 }, crossed), [[point.x - 6, point.y], [point.x - 28, point.y]]);
      const third = molecules(document)[2]!;
      for (const tool of [...bondTools, ...chainTools, "tool.cyclohexane"]) {
        await mount(tool, document);
        const before = molecules(current());
        await hover(point);
        expect(highlight(), tool).toEqual({ atomId: third.atoms[0]!.id, bond: false });
        await click(point);
        expect(molecules(current()).slice(0, 2), tool).toEqual(before.slice(0, 2));
        expect(molecules(current()), tool).toHaveLength(3);
        expect(grownFrom(third), tool).toEqual([third.atoms[0]!.id]);
      }
    });

    it("a click far out on a label grows from its atom, not from one its bonds bring nearer", async () => {
      const typedLabel = typed("OCC", "O", "CO2Me");
      const oxygen = change(typedLabel, molecules(typedLabel)[0]!.id, {
        atoms: molecules(typedLabel)[0]!.atoms.map((atom, index) => index === 1 ? { ...atom, element: "O" } : atom)
      } as Partial<MoleculeObject>);
      const document = drawnAt(oxygen, [[300, 300], [290, 282], [307, 300]]);
      const [molecule] = molecules(document);
      const source = labelOf(molecule!, "CO2Me").atom;
      expect(source).toMatchObject({ x: 300, y: 300 });
      for (const tool of [...bondTools, ...chainTools, "tool.cyclohexane"]) {
        await mount(tool, document);
        await hover({ x: 337, y: 300 });
        expect(highlight(), tool).toEqual({ atomId: source.id, bond: false });
        await click({ x: 337, y: 300 });
        expect(molecules(current()), tool).toHaveLength(1);
        // A double bond off a group label is refused; it is no bond off a carbon either.
        expect(grownFrom(molecule!), tool).toEqual(tool === "tool.doubleBond" ? [] : [source.id]);
      }
    });

    it("the source stays the atom pressed when the release slips into another's circle", async () => {
      // A 16 px bond, on which the NH2 stays centred (its bond keeps its floor there), so its letters reach toward the C:
      // on a 14 px bond the bond floor moves its H2 to the right, and no letter outside the N's circle is near the C's.
      const document = drawnAt(pasted("NC"), [[300, 300], [284, 300]]);
      const [molecule] = molecules(document);
      const [nitrogen, carbon] = molecule!.atoms;
      const press = { x: 292, y: 305.5 }, release = { x: 291.5, y: 302.5 };
      // Pressed on the N's letters, outside both circles; let go in the C's circle only.
      expect(labelOf(molecule!, "NH2").runs.some((run) => inBox(run, press))).toBe(true);
      expect(Math.min(gap(press, nitrogen!), gap(press, carbon!))).toBeGreaterThan(nativeAtomHitRadiusPx);
      expect(gap(release, carbon!)).toBeLessThan(nativeAtomHitRadiusPx);
      expect(gap(release, nitrogen!)).toBeGreaterThan(nativeAtomHitRadiusPx);
      for (const tool of bondTools) {
        await mount(tool, document);
        await hover(press);
        expect(highlight(), tool).toEqual({ atomId: molecule!.atoms[0]!.id, bond: false });
        await pointer("pointerdown", press);
        await pointer("pointermove", release);
        await pointer("pointerup", release);
        expect(molecules(current()), tool).toHaveLength(1);
        expect(grownFrom(molecule!), tool).toEqual([molecule!.atoms[0]!.id]);
      }
    });
  });

  // The other half: a bond let go on an atom's letters ends on that atom, as if it were let go on the atom's middle.
  describe("a bond let go on another atom's letters", () => {
    const tools = ["tool.bond", "tool.doubleBond", "tool.tripleBond", "tool.wedgeBond", "tool.hashedBond", "tool.wavyBond",
      "tool.dashedBond", "tool.boldBond", "tool.doubleBond:either", "tool.doubleBond:dashed"];
    const [N, H]: Point[] = [{ x: 300, y: 300 }, { x: 308.9, y: 300 }];
    /** An NH2 at (300, 300), its letters to the right of the N, and an ethane beside it whose first carbon is at `carbon`. */
    const amineBeside = (carbon: Point) => drawnAt(pasted("CC", { x: 100, y: 100 }, drawnAt(pasted("NC"), [[N!.x, N!.y], [289, 281]])),
      [[carbon.x, carbon.y], [carbon.x + 22, carbon.y]]);

    /** One drag on a fresh window: what it showed, what it left, what it said, and that one undo takes all of it back. */
    async function letGo(tool: string, document: ChemDraftDocument, from: Point, path: Point[], { altKey = false, percent = 100 } = {}) {
      await mount(tool, document, percent);
      const before = molecules(current());
      const shown = await dragHolding(altKey, from, ...path);
      const after = molecules(current()), said = status(), changed = undoable();
      if (changed) {
        await command("edit.undo");
        expect(molecules(current())).toEqual(before);
        expect(undoable()).toBe(false);
      }
      return { shown, after, said, changed };
    }

    it("the example: from a carbon of another molecule onto the H, 8.9 px from the N", async () => {
      const document = amineBeside({ x: 330.9, y: 300 });
      const { label, left, right } = labelOf(molecules(document)[0]!);
      expect(label).toBe("NH2");
      expect(H!.x).toBeGreaterThan(left); expect(H!.x).toBeLessThan(right);
      const { shown, after, changed } = await letGo("tool.bond", document, { x: 330.9, y: 300 }, [{ x: 320, y: 300 }, H!]);
      expect(changed).toBe(true);
      expect(after).toHaveLength(1);
      expect(after[0]!.atoms).toHaveLength(4);
      expect(after[0]!.bonds).toHaveLength(3);
      const end = (id: string) => after[0]!.atoms.find((atom) => atom.id === id)!;
      const added = after[0]!.bonds.at(-1)!;
      expect(end(added.fromAtomId)).toMatchObject({ element: "C", x: 330.9, y: 300 });
      expect(end(added.toAtomId)).toMatchObject({ element: "N", ...N });
      // The line shown before the release ends on the N, not on the H.
      const line = document.pages[0].objects[1]!;
      const x2 = Number(/x2="([^"]*)"/.exec(shown.line!)![1]), y2 = Number(/y2="([^"]*)"/.exec(shown.line!)![1]);
      expect(gap({ x: line.x + x2, y: line.y + y2 }, N!)).toBeLessThan(0.01);
    });

    it.each(tools)("%s: everywhere on the letters, with and without Option, what letting go on the N gives, shown first", async (tool) => {
      const document = amineBeside({ x: 330.9, y: 300 });
      const points = letterPoints(molecules(document)[0]!);
      expect(points.length).toBeGreaterThan(8);
      for (const altKey of [false, true]) {
        const onAtom = await letGo(tool, document, { x: 330.9, y: 300 }, [N!], { altKey });
        expect(onAtom.after.map((molecule) => molecule.atoms.length)).toEqual([4]);
        // Every third point: each is a window of its own.
        for (const point of points.filter((_, index) => index % 3 === 0)) {
          expect(await letGo(tool, document, { x: 330.9, y: 300 }, [point], { altKey }), `${altKey} at ${point.x}, ${point.y}`).toEqual(onAtom);
        }
      }
    });

    it.each(tools)("%s: begun on empty page, one more atom, joined to the N, shown first", async (tool) => {
      const document = drawnAt(pasted("NC"), [[300, 300], [289, 281]]);
      const from = { x: 336, y: 308 };
      for (const altKey of [false, true]) {
        const onAtom = await letGo(tool, document, from, [N!], { altKey });
        expect(onAtom.after.map((molecule) => molecule.atoms.length)).toEqual([3]);
        for (const point of [H!, { x: 314, y: 302 }]) {
          const onLetters = await letGo(tool, document, from, [{ x: 325, y: 305 }, point], { altKey });
          expect(onLetters, `${altKey} at ${point.x}`).toEqual(onAtom);
          expect(onLetters.shown.page).toEqual(onLetters.after);
        }
      }
    });

    it("closes a ring in one molecule with no extra carbon, at any zoom", async () => {
      // Six atoms round a ring, the bond from the last carbon to the N missing.
      const corner = (degrees: number) => [300 + 22 * Math.cos(degrees * Math.PI / 180), 300 + 22 * Math.sin(degrees * Math.PI / 180)] as const;
      const document = drawnAt(pasted("NCCCCC"), [30, 90, 150, 210, 270, 330].map(corner));
      const [open] = molecules(document);
      const { atom, right, bottom } = labelOf(open!, "NH2");
      const last = open!.atoms.at(-1)!;
      const onLetters = { x: right - 2, y: bottom - 4 };
      expect(gap(onLetters, atom)).toBeGreaterThan(nativeAtomHitRadiusPx);
      for (const percent of [100, 400, 50]) {
        const { shown, after, said, changed } = await letGo("tool.bond", document, last, [onLetters], { percent });
        expect(after).toHaveLength(1);
        expect(after[0]!.atoms.map(({ x, y }) => [x, y])).toEqual(open!.atoms.map(({ x, y }) => [x, y]));
        expect(after[0]!.bonds).toHaveLength(6);
        expect(after[0]!.bonds.at(-1)).toMatchObject({ fromAtomId: last.id, toAtomId: atom.id });
        expect({ shown, after, said, changed }).toEqual(await letGo("tool.bond", document, last, [atom], { percent }));
      }
    });

    it("the far letters of a long label count, though its atom is out of the drag's own reach", async () => {
      const label = drawnAt(typed("OCC", "O", "CO2CH2CH3"), [[300, 300], [289, 281], [267, 281]]);
      const { atom, right, bottom } = labelOf(molecules(label)[0]!, "CO2CH2CH3");
      const from = { x: right + 11, y: atom.y }, onLetters = { x: right - 2, y: bottom - 4 };
      // A drag looks for atoms one bond length and a hit radius around its source.
      expect(gap(from, atom)).toBeGreaterThan(22 + nativeAtomHitRadiusPx + 20);
      const beside = drawnAt(pasted("CC", { x: 100, y: 100 }, label), [[from.x, from.y], [from.x + 22, from.y]]);
      for (const [document, atoms] of [[beside, 5], [label, 4]] as const) {
        const result = await letGo("tool.bond", document, from, [onLetters]);
        expect(result.after.map((molecule) => molecule.atoms.length)).toEqual([atoms]);
        expect(result).toEqual(await letGo("tool.bond", document, from, [atom]));
      }
    });

    it("a refused bond is refused with the same message, and nothing changes", async () => {
      const label = drawnAt(typed("OCC", "O", "CO2Me"), [[300, 300], [289, 281], [267, 281]]);
      const { atom, right } = labelOf(molecules(label)[0]!, "CO2Me");
      const from = { x: right + 11, y: atom.y };
      const beside = drawnAt(pasted("CC", { x: 100, y: 100 }, label), [[from.x, from.y], [from.x + 22, from.y]]);
      for (const document of [beside, label]) {
        const result = await letGo("tool.doubleBond", document, from, [{ x: right - 2, y: atom.y }]);
        expect(result.said).toContain("Freeform bond not placed: ");
        expect(result.changed).toBe(false);
        expect(result.after).toEqual(molecules(document));
        expect(result).toEqual(await letGo("tool.doubleBond", document, from, [atom]));
      }
    });

    it("on a bonded neighbor's letters it changes that bond, beside its middle and beyond its circle", async () => {
      const document = drawnAt(pasted("NC"), [[300, 300], [300, 278]]);
      const [molecule] = molecules(document);
      const { atom, right } = labelOf(molecule!);
      const [, carbon] = molecule!.atoms;
      for (const altKey of [false, true]) for (const [tool, order] of [["tool.bond", "double"], ["tool.tripleBond", "triple"], ["tool.wedgeBond", "single"]] as const) {
        const onAtom = await letGo(tool, document, carbon!, [atom], { altKey });
        expect(onAtom.after[0]!.atoms).toEqual(molecule!.atoms);
        expect(onAtom.after[0]!.bonds.map((bond) => bond.order)).toEqual([order]);
        for (const point of [{ x: atom.x + 6, y: atom.y + 3 }, { x: right - 1, y: atom.y + 4 }]) {
          expect(await letGo(tool, document, carbon!, [point], { altKey }), `${tool} ${altKey} at ${point.x}`).toEqual(onAtom);
        }
      }
    });

    it("an atom's circle comes before the letters, the nearer of two labels next, and letters before an atom at the planned end", async () => {
      const carbon = { x: 330.9, y: 300 };
      const document = amineBeside(carbon);
      const joinedTo = async (page: ChemDraftDocument, point: Point) => {
        const { after } = await letGo("tool.bond", page, carbon, [point]);
        const grown = after.find((molecule) => molecule.id === molecules(document)[1]!.id)!;
        const { toAtomId } = grown.bonds.at(-1)!;
        const { element, x, y } = grown.atoms.find((atom) => atom.id === toAtomId)!;
        return { element, x, y, molecules: after.length };
      };
      // 8.9 px from the N, and 4 px from a carbon of a third molecule.
      const circle = drawnAt(pasted("CC", { x: 100, y: 200 }, document), [[H!.x, 304], [H!.x, 326]]);
      expect(await joinedTo(circle, H!)).toEqual({ element: "C", x: H!.x, y: 304, molecules: 2 });
      // A methanol whose HO reaches over the same H, its O nearer the pointer or farther than the N.
      const hydroxyl = drawnAt(pasted("OC", { x: 100, y: 200 }, document), [[319, 300], [330, 319]]);
      const other = labelOf(molecules(hydroxyl)[2]!);
      expect(other.left).toBeLessThan(309);
      expect(await joinedTo(hydroxyl, { x: 310.5, y: 300 })).toEqual({ element: "O", x: 319, y: 300, molecules: 2 });
      expect(await joinedTo(hydroxyl, { x: 308.6, y: 300 })).toEqual({ element: "N", ...N, molecules: 2 });
      // One bond length from the source toward the pointer, where a snapped drag would end, is an atom beyond its circle.
      const point = { x: 313, y: 304 };
      const planned = drawnAt(pasted("CC", { x: 100, y: 200 }, document), [[309.6, 294.3], [309.6, 272]]);
      expect(gap(point, { x: 309.6, y: 294.3 })).toBeGreaterThan(nativeAtomHitRadiusPx);
      expect(await joinedTo(planned, point)).toEqual({ element: "N", ...N, molecules: 2 });
    });

    it("on a page with a mark, the mark is shown where the release puts it, worked out once while the pointer stays on the letters", async () => {
      const plain = drawnAt(pasted("NC"), [[300, 300], [289, 281]]);
      const [amineMolecule] = molecules(plain);
      const marked = applyChargeToolAtNativeAtom(plain, { kind: "lone-pair" },
        { objectId: amineMolecule!.id, kind: "atom", atomId: labelOf(amineMolecule!).atom.id, distanceToPointer: 0 });
      const mark = marked.pages[0].objects.find((object) => object.type === "electron-mark")!;
      // The new bond comes from the side the lone pair is on, so the pair has to make room for it.
      const aim = Math.atan2(mark.y + mark.height / 2 - N!.y, mark.x + mark.width / 2 - N!.x);
      const carbon = plus(N!, 38 * Math.cos(aim), 38 * Math.sin(aim)), next = plus(N!, 60 * Math.cos(aim), 60 * Math.sin(aim));
      const document = drawnAt(pasted("CC", { x: 100, y: 100 }, marked), [[carbon.x, carbon.y], [next.x, next.y]]);
      // Its ink alone: the grab area around it stays where the mark is until the release.
      const painted = () => [...container.querySelectorAll(`[data-page-svg-object-visual="${mark.id}"] > :not(rect)`)].map((ink) => ink.outerHTML).join();
      await mount("tool.bond", document);
      const start = painted();
      const release = vi.spyOn(workflow, "nativeFreeformSingleBondToolAtPoint");
      await pointer("pointerdown", carbon);
      for (const x of [310.6, 310, 309.4, 308.9]) await pointer("pointermove", { x, y: 300 });
      expect(release).toHaveBeenCalledTimes(1);
      const shown = painted();
      await pointer("pointerup", H!);
      expect(molecules(current()).map((molecule) => molecule.atoms.length)).toEqual([4]);
      expect(start).toBeTruthy();
      expect(shown).not.toBe(start);
      expect(painted()).toBe(shown);
    });

    it("the letters of the atom it began on are never its end", async () => {
      const document = drawnAt(typed("OCC", "O", "CO2CH2CH3"), [[300, 300], [289, 281], [267, 281]]);
      const [molecule] = molecules(document);
      const { atom, right } = labelOf(molecule!, "CO2CH2CH3");
      // A short drag draws one bond length, a long one as far as the pointer: along the letters as anywhere else.
      for (const [x, end] of [[atom.x + 12, atom.x + 22], [right - 2, right - 2]] as const) {
        const { shown, after } = await letGo("tool.bond", document, atom, [{ x, y: atom.y }]);
        expect(shown.newAtom).toBe(true);
        expect(after[0]!.atoms).toHaveLength(4);
        expect(after[0]!.atoms.at(-1)!.x).toBeCloseTo(end, 6);
      }
    });

    it("just outside the letters, also after passing over them, it is the bond it was", async () => {
      const carbon = { x: 330.9, y: 300 };
      const document = amineBeside(carbon);
      const { right, bottom } = labelOf(molecules(document)[0]!);
      // 4 px off the letters' end, and under them.
      for (const point of [{ x: right + 4, y: 300 }, { x: right - 4, y: bottom + 2 }]) {
        const alone = await letGo("tool.bond", document, carbon, [point]);
        expect(alone.shown.newAtom).toBe(true);
        expect(alone.after.map((molecule) => molecule.atoms.length)).toEqual([2, 3]);
        expect(gap(alone.after[1]!.atoms.at(-1)!, carbon)).toBeCloseTo(22, 6);
        expect(await letGo("tool.bond", document, carbon, [H!, point])).toEqual(alone);
      }
    });
  });

  // What each drawing got wrong while the letters were one box and the place let go was looked up twice.
  describe("which atom a press and a let-go take", () => {
    /** The atom highlighted at `point`, which a click there grows. */
    async function pressed(document: ChemDraftDocument, point: Point) {
      await mount("tool.bond", document);
      const before = molecules(current());
      await hover(point);
      const { atomId, bond } = highlight();
      expect(bond).toBe(false);
      await click(point);
      const grown = molecules(current()).find((molecule, index) => molecule.atoms.length > before[index]!.atoms.length)!;
      expect(grown.bonds.at(-1)!.fromAtomId).toBe(atomId);
      const { element, x, y } = grown.atoms.find((atom) => atom.id === atomId)!;
      return { element, x, y };
    }

    /** Drags the Bond tool: the size of each molecule left, and the atom its new bond ends on, shown first. One undo takes it back. */
    async function dropped(document: ChemDraftDocument, from: Point, to: Point) {
      await mount("tool.bond", document);
      const before = molecules(current());
      const shown = await drag(from, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, to);
      const after = molecules(current());
      const grown = after.find((molecule) => molecule.bonds.length > (before.find(({ id }) => id === molecule.id)?.bonds.length ?? 0))!;
      const { fromAtomId, toAtomId } = grown.bonds.at(-1)!;
      const [end] = grown.atoms.filter(({ id }) => id === fromAtomId || id === toAtomId).sort((left, right) => gap(right, from) - gap(left, from));
      const source = before.find((molecule) => molecule.atoms.some((atom) => gap(atom, from) === 0));
      if (source) {
        const [x, y] = ["x2", "y2"].map((name) => Number(new RegExp(`${name}="([^"]*)"`).exec(shown.line!)![1]));
        expect(gap(plus(source, x!, y!), end!)).toBeLessThan(0.01);
      } else {
        expect(shown.page).toEqual(after);
      }
      await command("edit.undo");
      expect(molecules(current())).toEqual(before);
      expect(undoable()).toBe(false);
      return { sizes: after.map((molecule) => molecule.atoms.length), end: { element: end!.element, x: end!.x, y: end!.y } };
    }

    it("the blank strip under an H beside a hanging 2 is no letter: two molecules stay apart", async () => {
      const document = drawing([typed("OC", "O", "CO2H"), [300, 300], [278, 300]], ["CC", [331, 330], [353, 330]]);
      const [, two, hydrogen] = labelOf(molecules(document)[0]!, "CO2H").runs;
      const strip = { x: 331, y: 308 };
      expect(strip.y).toBeGreaterThan(hydrogen!.bottom); expect(strip.y).toBeLessThan(two!.bottom);
      const { sizes, end } = await dropped(document, { x: 331, y: 330 }, strip);
      expect(sizes).toEqual([2, 3]);
      expect(end.element).toBe("C");
      expect(gap(end, strip)).toBeLessThan(1e-6);
    });

    it("the drag's own atom does not hide the letters it covers", async () => {
      // By its round target: the last carbon of an open ring.
      const ring = drawing(["NCCCCC", [300, 300], [289, 281], [300, 262], [322, 262], [333, 281], [322, 300]]);
      for (const y of [303, 304]) {
        expect(await dropped(ring, { x: 322, y: 300 }, { x: 315, y })).toEqual({ sizes: [6], end: { element: "N", x: 300, y: 300 } });
      }
      // By its own letters: they are over the other label's there, and its center is nearer.
      const facing = drawing(["NC", [300, 300], [278, 300]], ["NC", [330, 300], [352, 300]]);
      expect(await dropped(facing, { x: 300, y: 300 }, { x: 313, y: 300 })).toEqual({ sizes: [4], end: { element: "N", x: 330, y: 300 } });
    });

    it("another atom at the very place of the label's atom does not take the bond from it", async () => {
      const document = drawing(["CC", [300, 300], [300, 278]], ["NC", [300, 300], [278, 300]], ["CC", [340, 300], [362, 300]]);
      const point = { x: 309, y: 300 }, nitrogen = { element: "N", x: 300, y: 300 };
      expect(await pressed(document, point)).toEqual(nitrogen);
      expect(await dropped(document, { x: 340, y: 300 }, point)).toEqual({ sizes: [2, 4], end: nitrogen });
      expect(await dropped(document, { x: 340, y: 326 }, point)).toEqual({ sizes: [2, 3, 2], end: nitrogen });
    });

    it("an atom lying on the drag's own atom is left out, its letters too", async () => {
      const document = drawing(["CC", [300, 300], [278, 300]], ["NC", [303, 300], [281, 300]], ["NC", [330, 300], [352, 300]]);
      expect(await dropped(document, { x: 300, y: 300 }, { x: 312, y: 300 })).toEqual({ sizes: [4, 2], end: { element: "N", x: 330, y: 300 } });
    });

    it("a letter drawn there comes before a nearer atom's label that only has a space there", async () => {
      const document = drawing(["[NH3+]C", [300, 300], [278, 300]], ["NC", [330, 300], [352, 300]], ["CC", [312, 268], [334, 268]]);
      const [ammonium, amine] = molecules(document).slice(0, 2).map((molecule) => labelOf(molecule));
      expect([ammonium!.label, amine!.label]).toEqual(["NH3+", "H2N"]);
      const point = { x: 312, y: 296 };
      expect([inBox(ammonium!, point), ammonium!.runs.some((run) => inBox(run, point))]).toEqual([true, false]);
      expect(amine!.runs.some((run) => inBox(run, point))).toBe(true);
      expect(await pressed(document, point)).toEqual({ element: "N", x: 330, y: 300 });
      expect(await dropped(document, { x: 312, y: 268 }, point)).toEqual({ sizes: [2, 4], end: { element: "N", x: 330, y: 300 } });
    });

    const dimethylamine = "N(CH3)2";
    it("another label's letters under a bracket label win", async () => {
      const document = drawing([typed("NC", "N", dimethylamine, drawing([typed("NC", "N", dimethylamine), [300, 300], [281, 289]])), [276, 314], [270, 335]]);
      const [upper, lower] = molecules(document).map((molecule) => labelOf(molecule));
      const point = { x: 289, y: 308.5 };
      expect([upper!, lower!].map(({ runs, letters }) => [runs, letters].map((boxes) => boxes.some((box) => inBox(box, point))))).toEqual([[true, false], [true, true]]);
      expect(gap(point, upper!.atom)).toBeLessThan(gap(point, lower!.atom));
      const second = { element: dimethylamine, x: 276, y: 314 };
      expect(await pressed(document, point)).toEqual(second);
      expect(await dropped(document, { x: 300, y: 340 }, point)).toEqual({ sizes: [2, 3], end: second });
    });

    it("a drop in the strip on blank page still joins, and a click there still adds to the label's atom", async () => {
      const document = drawing([typed("NC", "N", dimethylamine), [300, 300], [284, 284]], ["CC", [320, 340], [342, 340]]);
      const { runs: [run], letters: [letter] } = labelOf(molecules(document)[0]!);
      const nitrogen = { element: dimethylamine, x: 300, y: 300 };
      for (const x of [run!.left + 14, run!.right - 1]) {
        const point = { x, y: (letter!.bottom + run!.bottom) / 2 };
        expect([inBox(run!, point), inBox(letter!, point)]).toEqual([true, false]);
        expect(await pressed(document, point)).toEqual(nitrogen);
        expect(await dropped(document, { x: 320, y: 340 }, point)).toEqual({ sizes: [4], end: nitrogen });
        expect(await dropped(document, { x: 290, y: 340 }, point)).toEqual({ sizes: [3, 2], end: nitrogen });
      }
    });

    it("the round target of an atom comes before another's letters, also where the drag's own atom is bonded to it", async () => {
      const document = drawing(["NC", [300, 300], [278, 300]], ["CC", [317, 308], [339, 308]]);
      const [amine, ethane] = molecules(document);
      const point = { x: 312, y: 305 };
      expect(labelOf(amine!).runs.some((run) => inBox(run, point))).toBe(true);
      expect(await pressed(document, point)).toEqual({ element: "C", x: 317, y: 308 });
      await mount("tool.bond", document);
      await drag({ x: 339, y: 308 }, { x: 325, y: 306 }, point);
      expect(molecules(current())[0]).toEqual(amine);
      expect(molecules(current())[1]).toMatchObject({ atoms: ethane!.atoms, bonds: [{ id: ethane!.bonds[0]!.id, order: "double" }] });
    });
  });

  // Beside a label a bond's catcher ends with the line that shows, so the browser gives a press there to the page.
  describe("a bond lit beside a label is the bond a click changes", () => {
    /** One click after a hover: what was lit, whether the page got the press, and what came of it. One undo takes it back. */
    async function clicked(point: Point) {
      const before = molecules(current());
      await hover(point);
      const lit = highlight();
      const onPage = await click(point) === page();
      const after = molecules(current()), said = status(), changed = undoable(), selected = current().selection.objectIds;
      if (changed) {
        await command("edit.undo");
        expect(molecules(current())).toEqual(before);
        expect(undoable()).toBe(false);
      }
      return { lit, onPage, said, did: { after, changed, selected } };
    }

    it.each(["tool.bond", "tool.doubleBond", "tool.wedgeBond", "tool.chain", "tool.chainFlexible"])("%s: as a click on the bond's own line", async (tool) => {
      const document = drawing(["NC", [300, 300], [278, 300]]);
      const [molecule] = molecules(document);
      await mount(tool, document);
      const onLine = await clicked({ x: 286.8, y: 300 });
      expect(onLine).toMatchObject({ lit: { atomId: undefined, bond: true }, onPage: false });
      expect(onLine.did.after.map((candidate) => candidate.atoms)).toEqual([molecule!.atoms]);
      if (tool === "tool.bond" || tool === "tool.doubleBond") expect(onLine.did.after[0]!.bonds[0]!.order).toBe("double");
      // At its middle, and more than 3 px off it.
      for (const point of [{ x: 288.5, y: 298.5 }, { x: 288.5, y: 295.5 }, { x: 288, y: 305 }]) {
        await mount(tool, document);
        expect(await clicked(point), `${point.x}, ${point.y}`).toEqual({ ...onLine, onPage: true });
      }
    });

    it("a lit bond beside a bracket label keeps its click", async () => {
      const document = drawing([typed("NC", "N", "N(CH3)2"), [300, 300], [284, 284]], ["CC", [322, 298], [311, 317]]);
      const [amine, ethane] = molecules(document);
      const point = { x: 316.5, y: 307.5 }, { runs, letters } = labelOf(amine!);
      expect([runs, letters].map((boxes) => boxes.some((box) => inBox(box, point)))).toEqual([true, false]);
      await mount("tool.bond", document);
      const { lit, did: { after } } = await clicked(point);
      expect(lit).toEqual({ atomId: undefined, bond: true });
      expect(after[0]).toEqual(amine);
      expect(after[1]!.atoms).toEqual(ethane!.atoms);
      expect(after[1]!.bonds.map((bond) => bond.order)).toEqual(["double"]);
    });

    const labels = [["NH2", () => pasted("NC")], ["CO2H", () => typed("OC", "O", "CO2H")]] as const;
    const slopes = [["level", [278, 300]], ["at 30 degrees", [280.95, 311]]] as const;
    it.each(labels.flatMap(([label, make]) => slopes.flatMap(([slope, carbon]) => ["tool.bond", "tool.chain"].map((tool) =>
      [tool, label, slope, make, carbon] as const))))("%s: everywhere round %s and its bond, %s", async (tool, _label, slope, make, carbon) => {
      const document = drawnAt(make(), [[300, 300], carbon]);
      await mount(tool, document);
      const [molecule] = molecules(current());
      const { atom: labeled } = labelOf(molecule!);
      const onBond: Array<Awaited<ReturnType<typeof clicked>>> = [];
      for (let y = 288; y <= 313; y += 5) {
        for (let x = 273; x <= 338; x += 5) {
          const name = `${x}, ${y}`;
          // Well inside a round target nothing here is in question.
          if (molecule!.atoms.some((atom) => gap(atom, { x, y }) < 7)) continue;
          const result = await clicked({ x, y });
          const { lit: { atomId, bond }, did: { after } } = result;
          expect(after, name).toHaveLength(bond || atomId ? 1 : 2);
          const added = after[0]!.bonds.slice(molecule!.bonds.length);
          if (bond) onBond.push(result);
          else if (!atomId) expect(after[0], name).toEqual(molecule);
          else {
            // From the carbon a clicked chain can lie on the bond it has, and is refused.
            if (atomId === labeled.id || tool === "tool.bond") expect(added, name).not.toEqual([]);
            expect(added.every(({ fromAtomId }) => fromAtomId === atomId), name).toBe(true);
          }
        }
      }
      // One bond, one result, whichever element the browser gave the press to. On the page only where the part of the bond
      // nearest the point is bare: beside a part a label covers the page takes nothing of it (the unlit points above), so at
      // some slopes no point of this grid on the page has the bond.
      expect(onBond.some(({ onPage }) => !onPage)).toBe(true);
      if (slope === "level") expect(onBond.some(({ onPage }) => onPage)).toBe(true);
      for (const { did } of onBond) expect(did).toEqual(onBond[0]!.did);
    });
  });

  it("random labels crowded together: a press and a let-go take the atom the rule names, and off the letters nothing changes", () => {
    let seed = 20261223;
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
    const between = (low: number, high: number) => Math.round(2 * (low + random() * (high - low))) / 2;
    const heads = [["N", 0], ["O", 0], ["N", 1], ["O", -1], ["CO2H", 0], ["SO3H", 0], ["N(CH3)2", 0], ["B(OH)2", 0]] as const;
    const taken = { press: 0, letGo: 0, off: 0 };
    let inSpace = 0;
    for (let round = 0; round < 500; round += 1) {
      const places = Array.from({ length: 2 + round % 2 }, () => {
        const [element, formalCharge] = heads[Math.floor(random() * heads.length)]!;
        const turn = Math.floor(random() * 12) * Math.PI / 6, head = { x: between(275, 325), y: between(282, 318) };
        return { element, formalCharge, head, carbon: plus(head, 22 * Math.cos(turn), 22 * Math.sin(turn)) };
      });
      const pageOf = (labeled: boolean) => places.map(({ element, formalCharge, head, carbon }, index) => ({
        id: `m${index}`, type: "molecule", x: 200, y: 200, width: 200, height: 200, rotation: 0, style: {},
        atoms: [
          { id: `m${index}:head`, ...head, ...labeled ? { element, formalCharge, labelLiteral: element.length > 1 } : { element: "C", formalCharge: 0 } },
          { id: `m${index}:carbon`, element: "C", formalCharge: 0, ...carbon }
        ],
        bonds: [{ id: "bond", fromAtomId: `m${index}:head`, toAtomId: `m${index}:carbon`, order: "single" }],
        structure: "", structureFormat: "smiles", superatoms: [], rGroups: []
      } as unknown as MoleculeObject));
      const objects = pageOf(true), plain = pageOf(false);
      const atoms = objects.flatMap((molecule) => molecule.atoms);
      const labels = objects.map((molecule) => labelOf(molecule));
      const letGo = (page: MoleculeObject[], source: { id: string }, point: Point) => previewNativeMoleculeFreeformBondGrowth(
        page.find((molecule) => molecule.atoms.some((atom) => atom.id === source.id))!, source.id, point, 792, 612, { placementAltKey: false }, page);

      for (let index = 0; index < 24; index += 1) {
        const label = labels[index % labels.length]!, run = label.runs[index % label.runs.length]!;
        const source = atoms[Math.floor(random() * atoms.length)]!;
        // On a label: the nearest round target, else the nearest atom with a letter drawn there, else the nearest with
        // only space there; at a tie the one in front.
        const point = { x: between(run.left + 0.5, run.right - 0.5), y: between(run.top + 0.5, run.bottom - 0.5) };
        const drawn = labels.filter(({ letters }) => letters.some((box) => inBox(box, point))).map(({ atom }) => atom.id);
        const held = labels.filter(({ runs, between }) => [...runs, between].some((box) => inBox(box, point))).map(({ atom }) => atom.id);
        const rule = (among: typeof atoms) => {
          const nearest = (some: typeof atoms) => some.reduce<Point & { id: string } | undefined>((best, atom) => best && gap(best, point) < gap(atom, point) ? best : atom, undefined)?.id;
          return nearest(among.filter((atom) => gap(atom, point) <= 8)) ?? nearest(among.filter(({ id }) => drawn.includes(id))) ??
            nearest(among.filter(({ id }) => held.includes(id)));
        };
        const name = `${JSON.stringify(places)} at ${point.x}, ${point.y}`;
        const press = workflow.nativeLabelPressTarget({ objects }, point, undefined, STORED_MODEL_HIT_SCREEN_PX);
        expect(press?.kind === "atom" && press.atomId, `press: ${name}`).toBe(rule(atoms));
        taken.press += 1;
        // With a bond lit there, of whichever molecule, it is that bond where no letter is drawn and no round target is.
        const lit = { objectId: objects[index % objects.length]!.id, kind: "bond", bondId: "bond", distanceToPointer: 1,
          fromAtomId: `m${index % objects.length}:head`, toAtomId: `m${index % objects.length}:carbon` } as const;
        const onlySpace = drawn.length === 0 && atoms.every((atom) => gap(atom, point) > 8);
        const overBond = workflow.nativeLabelPressTarget({ objects }, point, lit, STORED_MODEL_HIT_SCREEN_PX);
        expect(overBond?.kind === "atom" ? overBond.atomId : overBond, `press on a lit bond: ${name}`).toEqual(onlySpace ? lit : rule(atoms));
        if (onlySpace) inSpace += 1;
        const others = atoms.filter((atom) => gap(atom, source) >= 4.5);
        if (held.some((id) => others.some((atom) => atom.id === id))) {
          const plan = letGo(objects, source, point);
          const end = plan?.otherMoleculeTarget?.atomId ?? plan?.targetAtomId ??
            [plan?.existingBond?.fromAtomId, plan?.existingBond?.toAtomId].find((id) => id !== source.id);
          expect(end, `let go from ${source.id}: ${name}`).toBe(rule(others));
          taken.letGo += 1;
        }

        // Round the letters and off them: what the same atoms with no label at all give.
        const beside = { x: between(label.left - 6, label.right + 6), y: between(label.top - 6, label.bottom + 6) };
        // Between a label's first run and its last lies the space that is the label's too.
        if (labels.some(({ runs }) => runs.some((box) => inBox(box, beside)) || beside.x > runs[0]!.right && beside.x < runs.at(-1)!.left)) continue;
        expect(workflow.nativeLabelPressTarget({ objects }, beside, undefined, STORED_MODEL_HIT_SCREEN_PX), name).toBeUndefined();
        expect(letGo(objects, source, beside), `off the letters at ${beside.x}, ${beside.y} from ${source.id}: ${name}`).toEqual(letGo(plain, source, beside));
        taken.off += 1;
      }
    }
    expect(Math.min(...Object.values(taken))).toBeGreaterThan(3000);
    expect(inSpace).toBeGreaterThan(100);
  });

  describe("the middle of a bond", () => {
    it.each([["OCC", "OH", "C3H8O"], ["NCC", "NH2", "C3H9N"]])("of %s, under the letters of its one label, is the letters'", async (smiles, label, formula) => {
      const document = pasted(smiles);
      const [molecule] = molecules(document);
      const { atom, left, right, top, bottom } = labelOf(molecule!, label);
      const middle = middleOf(molecule!, molecule!.bonds.find(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].includes(atom.id))!.id);
      expect(middle.x).toBeGreaterThan(left); expect(middle.x).toBeLessThan(right);
      expect(middle.y).toBeGreaterThan(top); expect(middle.y).toBeLessThan(bottom);
      for (const [tool, order] of [["tool.bond", "single"], ["tool.doubleBond", "double"], ["tool.tripleBond", "triple"]] as const) {
        await mount(tool, document);
        const before = molecules(current());
        await hover(middle);
        expect(highlight(), tool).toEqual({ atomId: atom.id, bond: false });
        await click(middle);
        const [after] = molecules(current());
        expect(molecules(current()), tool).toHaveLength(1);
        expect(after!.bonds.slice(0, -1), tool).toEqual(before[0]!.bonds);
        expect(after!.bonds.at(-1), tool).toMatchObject({ fromAtomId: atom.id, order });
        if (tool === "tool.bond") expect(after!.chemistry?.formula).toBe(formula);
        await command("edit.undo");
        expect(molecules(current()), tool).toEqual(before);
        expect(undoable(), tool).toBe(false);
      }
    });

    const levelAmine = () => drawing(["NC", [300, 300], [278, 300]]);

    it("a click on the left 3 px of the N in C-NH2 draws from the N", async () => {
      const document = levelAmine();
      const { atom, runs } = labelOf(molecules(document)[0]!, "NH2");
      for (const x of [289.5, 290.5, 291.5]) {
        const point = { x, y: 300 };
        expect(inBox(runs[0]!, point)).toBe(true);
        await mount("tool.bond", document);
        const before = molecules(current());
        await hover(point);
        expect(highlight(), `${x}`).toEqual({ atomId: atom.id, bond: false });
        await click(point);
        const [after] = await expectOneStep(before, "C2H7N", `${x}`);
        expect(after!.bonds.map((bond) => bond.order), `${x}`).toEqual(["single", "single"]);
        expect(after!.bonds[1], `${x}`).toMatchObject({ fromAtomId: atom.id, toAtomId: after!.atoms[2]!.id });
      }
    });

    it("the bare middle of C-NH2's bond is still the bond's", async () => {
      const document = levelAmine();
      for (const point of [{ x: 288.5, y: 300 }, { x: 288, y: 301.5 }]) {
        await mount("tool.bond", document);
        const before = molecules(current());
        await hover(point);
        expect(highlight(), `${point.x}`).toEqual({ atomId: undefined, bond: true });
        await click(point);
        const [after] = await expectOneStep(before, "CH3N", `${point.x}`);
        expect(after!.atoms, `${point.x}`).toEqual(before[0]!.atoms);
        expect(after!.bonds.map((bond) => bond.order), `${point.x}`).toEqual(["double"]);
      }
    });

    it("the middle of HO-NH2's bond is still the bond's", async () => {
      // In a 22 px label font, where no place of either label keeps the bond its floor, so both stay where they are
      // drawn and the NH2's letters cover the middle. At the paste's 15 px the bond floor moves the H2 off the bond,
      // and no letter is left over its middle.
      const pastedPair = pasted("NO");
      const document = change(pastedPair, molecules(pastedPair)[0]!.id,
        { style: { ...molecules(pastedPair)[0]!.style, atomLabelFontSizePx: 22 } } as Partial<MoleculeObject>);
      const [molecule] = molecules(document);
      const middle = middleOf(molecule!);
      expect([labelOf(molecule!, "NH2"), labelOf(molecule!, "HO")].some(({ runs }) => runs.some((run) => inBox(run, middle)))).toBe(true);
      // The very middle and the N's letters beside it, and on its other side the O's letters (at this size the N's too).
      for (const point of [middle, plus(middle, 2, 0), plus(middle, 0, -2), plus(middle, -2, 0)]) {
        await mount("tool.bond", document);
        const before = molecules(current());
        await hover(point);
        expect(highlight(), `${point.x}`).toEqual({ atomId: undefined, bond: true });
        await click(point);
        const [after] = await expectOneStep(before, "HNO", `${point.x}`);
        expect(after!.atoms, `${point.x}`).toEqual(before[0]!.atoms);
        expect(after!.bonds.map((bond) => bond.order), `${point.x}`).toEqual(["double"]);

        // A ring is fused to the bond: four new atoms, not the five or six of one on an atom or on its own.
        await mount("tool.cyclohexane", document);
        await hover(point);
        expect(highlight(), `ring ${point.x}`).toEqual({ atomId: undefined, bond: true });
        await click(point);
        expect(molecules(current()).map((candidate) => candidate.atoms.length), `ring ${point.x}`).toEqual([6]);
      }
    });

    const level = [
      ["NH-NH", () => drawing(["CNNC", [278, 300], [300, 300], [322, 300], [344, 300]]), 1, ["single", "double", "single"], "C2H6N2"],
      ["HO-NH2", () => drawing(["NO", [322, 300], [300, 300]]), 0, ["double"], "HNO"]
    ] as const;
    it.each(level)("a level %s bond keeps its middle", async (_name, make, index, orders, formula) => {
      const document = make();
      const middle = middleOf(molecules(document)[0]!, molecules(document)[0]!.bonds[index]!.id);
      expect(middle).toEqual({ x: 311, y: 300 });
      for (const x of [309, 311, 313]) {
        await mount("tool.bond", document);
        const before = molecules(current());
        await hover({ x, y: 300 });
        expect(highlight(), `${x}`).toEqual({ atomId: undefined, bond: true });
        await click({ x, y: 300 });
        const [after] = await expectOneStep(before, formula, `${x}`);
        expect(after!.atoms, `${x}`).toEqual(before[0]!.atoms);
        expect(after!.bonds.map((bond) => bond.order), `${x}`).toEqual(orders);
      }
    });

    // HO-NH2 for the covered case: a 22 px label font (no place of either label keeps the bond its floor, so both stay where they are
    // drawn), the 22 px bond at 60 degrees. The middle (300, 300) lies in the 1.9 px gap between the HO's letters (to y 298.83) and the
    // NH2's (from y 300.73), each of which covers a part of the bond beside it: of the 25 points within 3 px of the middle, 15 lie in a
    // label's box, 1 is blank paper beside a covered part of the bond, and 24 are lit as the bond (the 15 under the letters among them).
    // (At the paste's 15 px the bond floor moves the H2 off the bond, and nothing covers its middle; the pasted pair in 22 px lies wholly
    // under the letters, so no blank paper is left beside it.)
    const coveredPair = () => {
      const document = drawing(["NO", [305.5, 309.526], [294.5, 290.474]]);
      const [molecule] = molecules(document);
      return change(document, molecule!.id, { style: { ...molecule!.style, atomLabelFontSizePx: 22 } } as Partial<MoleculeObject>);
    };
    const drawings = [["C-NH2", levelAmine, false], ["HO-NH2", coveredPair, true]] as const;
    it.each(drawings.flatMap(([name, make, covered]) => ["tool.bond", "tool.chain", "tool.cyclohexane"].map((tool) => [name, tool, make, covered] as const)))(
      "of %s, %s: everywhere within 3 px of it, what is lit is what the click acts on", async (_name, tool, make, covered) => {
        const document = make();
        const [molecule] = molecules(document);
        const middle = middleOf(molecule!), [bond] = molecule!.bonds;
        const { atom, runs } = labelOf(molecule!, "NH2");
        const near = Array.from({ length: 49 }, (_, index) => plus(middle, index % 7 - 3, Math.floor(index / 7) - 3))
          .filter((point) => gap(point, middle) < 2.99);
        const lit = { atom: 0, bond: 0, nothing: 0 };
        const bondTarget = { objectId: molecule!.id, kind: "bond", bondId: bond!.id, fromAtomId: bond!.fromAtomId, toAtomId: bond!.toAtomId,
          distanceToPointer: 0 } as const;
        for (const point of near) {
          const name = `${point.x}, ${point.y}`;
          await mount(tool, document);
          // Blank paper (the page, in no label's box) beside a part of the bond that a label covers takes nothing of it, as with
          // the selection tools (`withBlankPaperBondRule`).
          const beside = elementAt(point) === page() && !atomLabelAtPoint(nativeAtomLabelPressBoxes(molecule!), point) &&
            workflow.nativeBondLineCoveredNearest(document.pages[0], bondTarget, point);
          await hover(point);
          const { atomId, bond: bondLit } = highlight();
          const onLetter = !covered && runs.some((run) => inBox(run, point));
          expect({ atomId, bondLit }, name).toEqual(onLetter ? { atomId: atom.id, bondLit: false }
            : beside ? { atomId: undefined, bondLit: false } : { atomId: undefined, bondLit: true });
          lit[beside ? "nothing" : bondLit ? "bond" : "atom"] += 1;
          await click(point);
          if (beside) {
            const [kept] = molecules(current());
            expect(kept!.atoms, name).toEqual(molecule!.atoms);
            expect(kept!.bonds, name).toEqual(molecule!.bonds);
            continue;
          }
          expect(molecules(current()), name).toHaveLength(1);
          const [after] = molecules(current());
          const added = after!.bonds.slice(1);
          if (atomId) {
            expect(after!.bonds[0], name).toEqual(bond);
            expect(added.some(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].includes(atomId)), name).toBe(true);
            expect(added.some(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].includes(molecule!.atoms[1]!.id)), name).toBe(false);
          } else if (tool === "tool.cyclohexane") {
            // Fused to the bond: both of its atoms are in the ring.
            expect(after!.atoms, name).toHaveLength(6);
            for (const { id } of molecule!.atoms) expect(added.some(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].includes(id)), name).toBe(true);
          } else {
            expect(after!.atoms, name).toEqual(molecule!.atoms);
            if (tool === "tool.bond") expect(after!.bonds[0]!.order, name).toBe("double");
          }
        }
        expect(lit.bond).toBeGreaterThan(10);
        if (covered) expect([lit.atom, lit.nothing > 0]).toEqual([0, true]);
        else expect([lit.atom > 5, lit.nothing]).toEqual([true, 0]);
      });

    it("is the letters' where the pointer is near it but not on the bond", async () => {
      const document = pasted("NN");
      const [molecule] = molecules(document);
      // On the NH2's N, 2.38 px off the bond's line (within its catcher at 400%, clear of its stroke), beside the middle:
      // the bond floor draws this NH2's H2 after its N, so its letters start 4.1 px right of the middle.
      const point = { x: 304.6, y: 294.6 };
      expect(gap(middleOf(molecule!), { x: 300, y: 300 })).toBeLessThan(0.01);
      expect(labelOf(molecule!, "NH2").runs[0]!.left).toBeLessThan(point.x);
      expect(labelOf(molecule!, "NH2").runs.some((run) => inBox(run, point))).toBe(true);
      for (const tool of ["tool.cyclohexane", "tool.bond", "tool.chain"]) {
        await mount(tool, document, 400);
        await hover(point);
        const { atomId, bond } = highlight();
        expect([atomId, bond], tool).toEqual([labelOf(molecule!, "NH2").atom.id, false]);
        await click(point);
        const [after] = molecules(current());
        expect(molecules(current()), tool).toHaveLength(1);
        expect(after!.atoms.length, tool).toBeGreaterThan(2);
        expect(after!.bonds.slice(1).flatMap((candidate) => [candidate.fromAtomId, candidate.toAtomId]), tool).toContain(atomId);
      }
    });

    it.each(["tool.bond", "tool.doubleBond", "tool.wedgeBond", "tool.cyclohexane", "tool.chain", "tool.chainFlexible"])(
      "%s: a press there never adds a separate molecule, though the browser gives it to the page", async (tool) => {
        // The bond shows a hair of its line between two labels, and its catcher is no longer than that.
        const document = labelsMeetOverBond();
        const [molecule] = molecules(document);
        const [bond] = molecule!.bonds;
        const middle = middleOf(molecule!, bond!.id);
        const near = Array.from({ length: 49 }, (_, index) => plus(middle, index % 7 - 3, Math.floor(index / 7) - 3))
          .filter((point) => gap(point, middle) < 2.99);
        const reachedPage: Point[] = [];
        for (const point of [{ x: 309, y: 300 }, ...near]) {
          const name = `${point.x - middle.x}, ${point.y - middle.y}`;
          await mount(tool, document);
          await hover(point);
          expect(highlight(), name).toEqual({ atomId: undefined, bond: true });
          if (await click(point) === page()) reachedPage.push(point);
          expect(molecules(current()), name).toHaveLength(1);
          const [after] = molecules(current());
          const edited = after!.bonds.find((candidate) => candidate.id === bond!.id)!;
          if (tool === "tool.bond" || tool === "tool.doubleBond") expect(edited.order, name).toBe("double");
          if (tool === "tool.wedgeBond") expect(edited.display?.bondStyle, name).toBe("wedge");
          expect(after!.atoms, name).toHaveLength(tool === "tool.cyclohexane" ? 7 : 3);
        }
        expect(reachedPage).toContainEqual({ x: 309, y: 300 });
        expect(reachedPage.length).toBeGreaterThan(10);
      });
  });

  // An element label among two or more bonds writes its hydrogens where no bond ends at them (`hydrogenSideAnchor`): beside the
  // element, or on a line of their own below or above it. A press and a let-go on the moved H, on its count, on a sign and in the
  // narrow gap between the two lines are on the atom; beside the letters they are on the page.
  describe("a label with its hydrogens moved off the element's line", () => {
    const bigLabels = (document: ChemDraftDocument) => {
      const [molecule] = molecules(document);
      return change(document, molecule!.id, { style: { ...molecule!.style, atomLabelFontSizePx: 30 } } as Partial<MoleculeObject>);
    };
    type Side = "below" | "above" | "left";
    // The carbons lie up to either side of the N for an H below it, down to either side for an H above, to the right for an H on the left.
    const cases: Array<[name: string, make: () => ChemDraftDocument, label: string, side: Side, gapReachable: boolean]> = [
      ["NH, H below", () => drawnAt(pasted("CNC"), [[281, 289], [300, 300], [319, 289]]), "NH", "below", false],
      ["NH, H above", () => drawnAt(pasted("CNC"), [[281, 311], [300, 300], [319, 311]]), "NH", "above", false],
      ["NH2+, H2 below", () => drawnAt(pasted("C[NH2+]C"), [[281, 289], [300, 300], [319, 289]]), "NH2+", "below", false],
      ["NH2+, H2 above", () => drawnAt(pasted("C[NH2+]C"), [[281, 311], [300, 300], [319, 311]]), "NH2+", "above", true],
      ["NH, H below, in a 30 px font", () => bigLabels(drawnAt(pasted("CNC"), [[281, 289], [300, 300], [319, 289]])), "NH", "below", true],
      ["HN, H on the left", () => drawnAt(pasted("CNC"), [[322, 290], [300, 300], [322, 310]]), "NH", "left", false]
    ];

    /** The N's label as drawn, the points on its parts beyond the atom's circle, and the points just beside its letters. */
    function readLabel(document: ChemDraftDocument, label: string, side: Side) {
      const [molecule] = molecules(document);
      const plan = planMoleculeAtomLabels(molecule!).find((candidate) => candidate.label === label)!;
      expect(plan.labelAnchor?.hydrogens, label).toBe(side);
      const { atom, runs } = labelOf(molecule!, label);
      const run = (text: string) => plan.layout.runs.findIndex((candidate) => candidate.text === text);
      const [element, hydrogen] = [runs[run("N")]!, runs[run("H")]!];
      const count = run("2") < 0 ? undefined : runs[run("2")], sign = plan.layout.chargeHitBounds ? runs.at(-1) : undefined;
      const middle = (box: Box): Point => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });
      // Between the two lines: from the ink of the upper letter to that of the lower, as wide as the two.
      const between: Box | undefined = side === "left" ? undefined : {
        left: Math.max(element.left, hydrogen.left), right: Math.min(element.right, hydrogen.right),
        top: side === "below" ? element.bottom : hydrogen.bottom, bottom: side === "below" ? hydrogen.top : element.top
      };
      const beyond = (point: Point) => gap(point, atom) > nativeAtomHitRadiusPx + 0.2;
      const gapPoints = between ? [middle(between), plus(middle(between), 0.4 - (between.right - between.left) / 2, 0),
        plus(middle(between), (between.right - between.left) / 2 - 0.4, 0)].filter(beyond) : [];
      const onLabel: Array<[string, Point]> = [
        ["the H", middle(hydrogen)], ...(count ? [["its count", middle(count)] as [string, Point]] : []),
        ...(sign ? [["the sign", middle(sign)] as [string, Point]] : []), ...gapPoints.map((point): [string, Point] => ["the gap", point])
      ];
      // 2.5 px past each letter, clear of every other run, of the atom's circle and of every bond (which a pointer near it lights).
      const toBond = (point: Point, { fromAtomId, toAtomId }: MoleculeObject["bonds"][number]) => {
        const [from, to] = [fromAtomId, toAtomId].map((id) => molecule!.atoms.find((candidate) => candidate.id === id)!);
        const along = Math.max(0, Math.min(1, ((point.x - from!.x) * (to!.x - from!.x) + (point.y - from!.y) * (to!.y - from!.y)) / gap(from!, to!) ** 2));
        return gap(point, { x: from!.x + (to!.x - from!.x) * along, y: from!.y + (to!.y - from!.y) * along });
      };
      const beside = [element, hydrogen].flatMap((letter) => [letter.left - 2.5, letter.right + 2.5].map((x) => ({ x, y: middle(letter).y })))
        .filter((point) => beyond(point) && molecule!.bonds.every((bond) => toBond(point, bond) > 11)
          && runs.every((box) => !inBox({ left: box.left - 0.5, right: box.right + 0.5, top: box.top - 0.5, bottom: box.bottom + 0.5 }, point)));
      return { molecule: molecule!, atom, element, hydrogen, between, onLabel, beside, hydrogenSide: side, gapPoints };
    }

    /** The atoms of the one molecule `before` that the gesture gave a bond. */
    const addedTo = (before: MoleculeObject) => {
      const after = molecules(current()).find((candidate) => candidate.id === before.id)!;
      return [...new Set(after.bonds.slice(before.bonds.length).flatMap((bond) => [bond.fromAtomId, bond.toAtomId]))].filter((id) => before.atoms.some((atom) => atom.id === id));
    };

    it.each(cases)("%s: a click on the H, its count, its sign and the gap acts on the N as a click on the N does", async (_name, make, label, side, gapReachable) => {
      const document = make();
      const { molecule, atom, onLabel, gapPoints } = readLabel(document, label, side);
      expect(onLabel.length).toBeGreaterThanOrEqual(1);
      // Where the two lines are far enough apart that the gap lies outside the atom's circle, it is clicked too.
      if (gapReachable) expect(gapPoints.length).toBeGreaterThan(0);
      for (const tool of ["tool.bond", "tool.cyclohexane"]) {
        for (const [part, point] of onLabel) {
          const name = `${tool} on ${part} at ${point.x - atom.x}, ${point.y - atom.y}`;
          // What the same click in the same direction gives inside the atom's circle.
          const toward = 4 / gap(point, atom);
          await mount(tool, document);
          await click(plus(atom, (point.x - atom.x) * toward, (point.y - atom.y) * toward));
          const onAtom = molecules(current());

          await mount(tool, document);
          const before = molecules(current());
          await hover(point);
          expect(highlight(), name).toEqual({ atomId: atom.id, bond: false });
          await click(point);
          expect(molecules(current()), name).toHaveLength(1);
          expect(molecules(current()), name).toEqual(onAtom);
          expect(molecules(current())[0]!.atoms.length, name).toBeGreaterThan(before[0]!.atoms.length);
          expect(addedTo(molecule), name).toContain(atom.id);
          expect(molecules(current())[0]!.bonds.slice(0, molecule.bonds.length), name).toEqual(molecule.bonds);
          await command("edit.undo");
          expect(molecules(current()), name).toEqual(before);
          expect(undoable(), name).toBe(false);
        }
      }
    });

    it.each(cases)("%s: a click just beside the letters is a new molecule on the page, and leaves this one as it was", async (_name, make, label, side) => {
      const document = make();
      const { atom, beside } = readLabel(document, label, side);
      expect(beside.length).toBeGreaterThanOrEqual(1);
      for (const tool of ["tool.bond", "tool.cyclohexane"]) {
        for (const point of beside) {
          const name = `${tool} at ${point.x - atom.x}, ${point.y - atom.y}`;
          await mount(tool, document);
          expect(elementAt(point), name).toBe(page());
          const before = molecules(current());
          await hover(point);
          expect(highlight(), name).toEqual({ atomId: undefined, bond: false });
          await click(point);
          const after = molecules(current());
          expect(after, name).toHaveLength(2);
          expect(after[0], name).toEqual(before[0]);
        }
      }
    });

    /** One drag of the Bond tool begun at `from`, let go at `point`: what it showed, left and said; one undo takes it back. */
    async function letGoAt(document: ChemDraftDocument, from: Point, point: Point) {
      await mount("tool.bond", document);
      const before = molecules(current());
      const shown = await drag(from, plus(from, (point.x - from.x) / 2, (point.y - from.y) / 2), point);
      const after = molecules(current()), said = status(), changed = undoable();
      if (changed) {
        await command("edit.undo");
        expect(molecules(current())).toEqual(before);
        expect(undoable()).toBe(false);
      }
      return { shown, after, said, changed };
    }

    /** Where the line shown by a drag from the second molecule of `document` ends, on the page. */
    const endShown = (document: ChemDraftDocument, line: string) => {
      const [x2, y2] = ["x2", "y2"].map((name) => Number(new RegExp(`${name}="([^"]*)"`).exec(line)![1]));
      return plus(document.pages[0].objects[1]!, x2!, y2!);
    };

    it.each(cases)("%s: a bond from another molecule let go on the H, its count, its sign or the gap ends on the N; beside the letters, on a new atom", async (_name, make, label, side) => {
      const alone = make();
      const { molecule, atom, onLabel, beside } = readLabel(alone, label, side);
      // Two carbons of another molecule a little over a bond length from the letters, on the side the H is.
      const from = plus(atom, side === "left" ? -30 : 26, side === "above" ? -26 : 24);
      const document = drawnAt(pasted("CC", { x: 100, y: 100 }, alone), [[from.x, from.y], [from.x + 22, from.y]]);
      const onAtom = await letGoAt(document, from, atom);
      expect(onAtom.changed).toBe(true);
      expect(onAtom.after.map((candidate) => candidate.atoms.length)).toEqual([molecule.atoms.length + 2]);
      for (const [part, point] of onLabel) {
        const result = await letGoAt(document, from, point);
        expect(result, part).toEqual(onAtom);
        // The line shown before the release ends on the N, not where the pointer is.
        expect(gap(endShown(document, result.shown.line!), atom), part).toBeLessThan(0.01);
      }
      for (const point of beside) {
        const name = `beside at ${point.x - atom.x}, ${point.y - atom.y}`;
        const result = await letGoAt(document, from, point);
        expect(result.after.map((candidate) => candidate.atoms.length), name).toEqual([molecule.atoms.length, 3]);
        expect(result.after[0], name).toEqual(molecule);
        // The line shown ends where the release puts its own new atom, the way the pointer was, and not on the N (the round
        // end it draws there is no proof: a join to another molecule draws it too).
        const end = endShown(document, result.shown.line!), added = result.after[1]!.atoms.at(-1)!;
        expect(gap(end, added), name).toBeLessThan(0.01);
        expect(gap(end, atom), name).toBeGreaterThan(nativeAtomHitRadiusPx);
        const cross = (end.x - from.x) * (point.y - from.y) - (end.y - from.y) * (point.x - from.x);
        expect(Math.abs(cross) / gap(from, end) / gap(from, point), name).toBeLessThan(Math.sin(15 * Math.PI / 180));
      }
    });

    // Each of the two lines has a blank of its own: here the N's is the hair before its sign, or that after its mass number,
    // and the H's the hair before its 2, which was no part of the label while a label kept only one.
    describe("the hair between the H and its count", () => {
      const face = { family: "Patrick Hand", status: "loaded" } as FontFace;
      const fonts = { load: async () => [face], check: () => true, forEach: (callback: (value: FontFace) => void) => callback(face) };
      const styledAs = (document: ChemDraftDocument, style: Record<string, unknown>, isotope?: number) => {
        const [molecule] = molecules(document);
        return change(document, molecule!.id, { style: { ...molecule!.style, ...style },
          atoms: molecule!.atoms.map((atom) => atom.element === "N" && isotope ? { ...atom, isotope } : atom) } as Partial<MoleculeObject>);
      };
      const ammonium = () => drawnAt(pasted("C[NH2+]C"), [[284.444, 284.444], [300, 300], [315.556, 284.444]]);
      afterEach(() => { Reflect.deleteProperty(document, "fonts"); });

      it.each<[string, () => ChemDraftDocument, string, Point | undefined]>([
        ["NH2+ in 24 px Courier", () => styledAs(ammonium(), { atomLabelFontFamily: "Courier New, Courier, monospace", atomLabelFontSizePx: 24 }), "NH2+", { x: 308, y: 325 }],
        ["15NH2+, handwritten", () => styledAs(ammonium(), { atomLabelFontFamily: "Patrick Hand, cursive", atomLabelFontSizePx: 24 }, 15), "15NH2+", undefined]
      ])("%s: a click there and a bond let go there act on the N", async (_name, make, label, given) => {
        Object.defineProperty(document, "fonts", { configurable: true, get: () => fonts });
        const alone = make(), [molecule] = molecules(alone);
        const { atom, runs } = labelOf(molecule!, label);
        const plan = planMoleculeAtomLabels(molecule!).find((candidate) => candidate.label === label)!;
        const run = (text: string) => runs[plan.layout.runs.findIndex((candidate) => candidate.text === text)]!;
        const [hydrogen, count] = [run("H"), run("2")];
        const point = given ?? { x: (hydrogen.right + count.left) / 2, y: (hydrogen.top + hydrogen.bottom) / 2 };
        // Between the two, on no ink and beyond the N's own circle.
        expect(point.x).toBeGreaterThan(hydrogen.right);
        expect(point.x).toBeLessThan(count.left);
        expect(runs.some((box) => inBox(box, point))).toBe(false);
        expect(gap(point, atom)).toBeGreaterThan(nativeAtomHitRadiusPx);

        await mount("tool.bond", alone);
        const before = molecules(current());
        await hover(point);
        expect(highlight()).toEqual({ atomId: atom.id, bond: false });
        await click(point);
        expect(molecules(current()).map((candidate) => candidate.atoms.length)).toEqual([molecule!.atoms.length + 1]);
        expect(addedTo(molecule!)).toContain(atom.id);
        await command("edit.undo");
        expect(molecules(current())).toEqual(before);

        const from = plus(atom, 30, 34);
        const both = drawnAt(pasted("CC", { x: 100, y: 100 }, alone), [[from.x, from.y], [from.x + 22, from.y]]);
        const onAtom = await letGoAt(both, from, atom), result = await letGoAt(both, from, point);
        expect(onAtom.after.map((candidate) => candidate.atoms.length)).toEqual([molecule!.atoms.length + 2]);
        expect(result).toEqual(onAtom);
        expect(gap(endShown(both, result.shown.line!), atom)).toBeLessThan(0.01);
      });
    });
  });

  // The box a charge sign is hit by is its run's whole layout box, with blank over and under the ink. With the hydrogens to the
  // left of the N the sign stands right below or above a bond, that blank over the bond's own line: there it is the bond's.
  describe("a charge sign beside a bond", () => {
    const presets = [Acs1996StylePreset, DocumentStylePreset, ChemDraftSyntheticStylePreset, RscJournalStylePreset, SketchStylePreset];
    /** C[NH2+]O or C[NH2+]C in the preset's style, its N at (300, 300), the carbon at `turn` degrees and the other atom `wide` farther on. */
    function ammonium(preset: ChemDraftStylePreset, end: string, turn: number, wide: number): MoleculeObject {
      const [first, second] = [turn, turn + wide].map((degrees) => ({ formalCharge: 0,
        x: 300 + preset.drawing.bondLengthPx * Math.cos(degrees * Math.PI / 180), y: 300 - preset.drawing.bondLengthPx * Math.sin(degrees * Math.PI / 180) }));
      return {
        id: "m", type: "molecule", x: 250, y: 250, width: 100, height: 100, rotation: 0,
        style: { ...stylePresetToObjectStyle(preset), source: "chemdraft-native-drawing" },
        atoms: [{ id: "n", element: "N", formalCharge: 1, x: 300, y: 300 }, { id: "c", element: "C", ...first }, { id: "e", element: end, ...second }],
        bonds: ["c", "e"].map((toAtomId) => ({ id: `n-${toAtomId}`, fromAtomId: "n", toAtomId, order: "single" })),
        structure: "", structureFormat: "smiles", superatoms: [], rGroups: []
      } as unknown as MoleculeObject;
    }
    const inkOf = (molecule: MoleculeObject, atomId: string) => {
      const plan = planMoleculeAtomLabels(molecule).find((candidate) => candidate.atom.id === atomId);
      return !plan ? [] : atomLabelInkBoxes(plan).map(({ x, y, width, height }): Box =>
        ({ left: plan.anchor.x + x, right: plan.anchor.x + x + width, top: plan.anchor.y + y, bottom: plan.anchor.y + y + height }));
    };
    const center = ({ left, right, top, bottom }: Box): Point => ({ x: (left + right) / 2, y: (top + bottom) / 2 });
    /** What hover, selection and the eraser take at `point`, given the target the canvas draws there for the N's sign, and what the Bond tool takes. */
    function taken(molecule: MoleculeObject, point: Point) {
      const box = nativeAtomLabelChargeHitBoxes(molecule).find(({ atomId, x, y, width, height }) =>
        atomId === "n" && inBox({ left: x, right: x + width, top: y, bottom: y + height }, point));
      const rect = window.document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.setAttribute("data-hit-target", "atom");
      rect.setAttribute("data-atom-id", "n");
      const hit = nativeMoleculeHitFromPointerTarget(molecule, point, box ? rect : undefined, { bondHitRadius: 8 });
      const target: workflow.NativeMoleculeDeleteTarget | undefined = hit && { objectId: molecule.id, ...hit };
      const press = workflow.nativeLabelPressTarget({ objects: [molecule] }, point, target, STORED_MODEL_HIT_SCREEN_PX) ?? target;
      const name = (part: workflow.NativeMoleculeDeleteTarget | undefined) => part?.kind === "bond" ? part.bondId : part?.atomId;
      return { hover: name(target), bondTool: name(press) };
    }
    beforeEach(() => {
      const face = { family: "Patrick Hand", status: "loaded" } as FontFace;
      Object.defineProperty(document, "fonts", { configurable: true,
        get: () => ({ load: async () => [face], check: () => true, forEach: (callback: (value: FontFace) => void) => callback(face) }) });
    });
    afterEach(() => { Reflect.deleteProperty(document, "fonts"); });

    it.each(presets.map((preset) => [preset.name, preset] as const))("%s: the middle of a bond is the bond's and the middle of the sign's ink the N's, all the way round", (_name, preset) => {
      let middles = 0, underLetters = 0;
      for (const end of ["O", "C"]) for (const wide of [60, 108, 120]) for (let turn = 0; turn < 360; turn += 5) {
        const molecule = ammonium(preset, end, turn, wide), at = `C[NH2+]${end} at ${turn}, ${wide} wide`;
        const ink = inkOf(molecule, "n"), sign = ink.pop()!;
        for (const { id } of molecule.bonds) {
          const middle = middleOf(molecule, id);
          expect(inBox(sign, middle), at).toBe(false);
          // Where both bonds leave to the left at 60 degrees, a centered NH2+ draws its N over a middle: for the drawing tools a
          // letter is its atom's, as before, but on a bond between two labels (75 of these 4320 middles, over all presets).
          const underLetter = ink.some((letter) => inBox(letter, middle));
          if (underLetter) expect(wide, at).toBe(60);
          const letterHasIt = underLetter && (id === "n-c" || end === "C");
          expect(taken(molecule, middle), `${id}, ${at}`).toEqual({ hover: id, bondTool: letterHasIt ? "n" : id });
          middles += 1;
          if (letterHasIt) underLetters += 1;
        }
        // In one shape the sign is drawn over the O's own letter, and the O is the nearer of the two.
        const point = center(sign), other = inkOf(molecule, "e").some((letter) => inBox(letter, point));
        if (other) expect([preset.id, end, turn, wide]).toEqual([Acs1996StylePreset.id, "O", 265, 108]);
        expect(taken(molecule, point), `the sign, ${at}`).toEqual({ hover: "n", bondTool: other ? "e" : "n" });
      }
      expect(middles).toBe(864);
      expect(underLetters).toBeLessThanOrEqual(30);
    });

    it("everywhere in the box of a sign beside moved hydrogens: its ink is the N's, its blank the nearer's of ink and bond, for every tool alike", () => {
      let bonds = 0, atoms = 0;
      for (const preset of presets) for (const end of ["O", "C"]) for (const wide of [60, 108, 120]) for (let turn = 0; turn < 360; turn += 15) {
        const molecule = ammonium(preset, end, turn, wide), ink = inkOf(molecule, "n"), sign = ink.pop()!;
        // A label left centered keeps the whole of its sign's box, as before.
        const moved = planMoleculeAtomLabels(molecule).find(({ atom }) => atom.id === "n")!.labelAnchor !== undefined;
        const [box] = nativeAtomLabelChargeHitBoxes(molecule).filter(({ atomId }) => atomId === "n");
        if (!box) continue;
        const toLine = (point: Point, toAtomId: string) => {
          const to = molecule.atoms.find(({ id }) => id === toAtomId)!, length = gap(to, molecule.atoms[0]!);
          const along = Math.max(0, Math.min(1, ((point.x - 300) * (to.x - 300) + (point.y - 300) * (to.y - 300)) / length ** 2));
          return gap(point, { x: 300 + (to.x - 300) * along, y: 300 + (to.y - 300) * along });
        };
        for (let across = 0.02; across < 1; across += 0.12) for (let down = 0.02; down < 1; down += 0.12) {
          const point = { x: box.x + box.width * across, y: box.y + box.height * down };
          // An atom's circle comes first, and another letter there has its own rule.
          if (molecule.atoms.some((atom) => gap(atom, point) <= nativeAtomHitRadiusPx) || [...ink, ...inkOf(molecule, "e")].some((letter) => inBox(letter, point))) continue;
          const toInk = Math.hypot(Math.max(sign.left - point.x, 0, point.x - sign.right), Math.max(sign.top - point.y, 0, point.y - sign.bottom));
          const nearest = ["c", "e"].sort((left, right) => toLine(point, left) - toLine(point, right))[0]!, off = toLine(point, nearest) - toInk;
          if (Math.abs(off) < 0.01 || Math.abs(toLine(point, "c") - toLine(point, "e")) < 0.01) continue;
          const expected = moved && off < 0 && toLine(point, nearest) <= 8 ? `n-${nearest}` : "n";
          expect(taken(molecule, point), `${preset.id} C[NH2+]${end} at ${turn}, ${wide} wide: ${point.x}, ${point.y}`).toEqual({ hover: expected, bondTool: expected });
          if (expected === "n") atoms += 1; else bonds += 1;
        }
      }
      expect(bonds).toBeGreaterThan(100);
      expect(atoms).toBeGreaterThan(bonds);
    }, 60_000);

    describe("C[NH2+]O in the ACS 1996 style, its N-O bond level and its + at the N's upper left", () => {
      // Main stood the + below the level N-O bond, its box over that bond's middle (309.6, 300): (0.441, 0.376) em from the N, the box
      // 305.9 to 311.7 across and 299.8 to 310.2 down. The one rule for a sign beside moved hydrogens stands it nearest the N, raised before
      // it, over the H2: (-0.419, -0.780) em, the box 294.4 to 300.3 across and 284.4 to 294.8 down. A scan of this molecule in this style, with
      // each of its two bonds at every 5 degrees, found no turn at which the box of a sign beside moved hydrogens covers the middle of a bond,
      // so the two tests below take the middle of the bond up and to the right, the N-C bond (the C at 60 degrees), which the sign's box clears.
      const levelBond = () => {
        const drawn = drawnAt(pasted("C[NH2+]O"), [[309.6, 283.372], [300, 300], [319.2, 300]]), [molecule] = molecules(drawn);
        return change(drawn, molecule!.id, { style: { ...stylePresetToObjectStyle(Acs1996StylePreset), source: "chemdraft-native-drawing" } } as Partial<MoleculeObject>);
      };
      /** The N, its bond to the C, the middle of that bond, and the middle of its sign's ink, which lies outside the N's circle. */
      const parts = (molecule: MoleculeObject) => {
        const nitrogen = molecule.atoms.find(({ element }) => element === "N")!, carbon = molecule.atoms.find(({ element }) => element === "C")!;
        const bond = molecule.bonds.find(({ fromAtomId, toAtomId }) => [fromAtomId, toAtomId].every((id) => id === nitrogen.id || id === carbon.id))!;
        const sign = center(inkOf(molecule, nitrogen.id).at(-1)!), middle = middleOf(molecule, bond.id);
        expect(gap(sign, nitrogen)).toBeGreaterThan(nativeAtomHitRadiusPx);
        expect(gap(middle, nitrogen)).toBeGreaterThan(nativeAtomHitRadiusPx);
        expect(gap(middle, carbon)).toBeGreaterThan(nativeAtomHitRadiusPx);
        return { nitrogen, bond, sign, middle };
      };

      it("a click at the middle of the bond changes the bond; on the + it draws from the N", async () => {
        const document = levelBond(), [molecule] = molecules(document), { nitrogen, bond, sign, middle } = parts(molecule!);
        const [box] = nativeAtomLabelChargeHitBoxes(molecule!);
        // The + stands at the N's upper left, its box clear of the bond's middle and of the level N-O bond's.
        expect(inBox({ left: box!.x, right: box!.x + box!.width, top: box!.y, bottom: box!.y + box!.height }, middle)).toBe(false);
        expect(inBox({ left: box!.x, right: box!.x + box!.width, top: box!.y, bottom: box!.y + box!.height }, { x: 309.6, y: 300 })).toBe(false);
        expect(sign.x).toBeLessThan(nitrogen.x);
        expect(sign.y).toBeLessThan(nitrogen.y);
        for (const tool of ["tool.bond", "tool.doubleBond"]) {
          await mount(tool, document);
          await hover(middle);
          expect(highlight(), tool).toEqual({ atomId: undefined, bond: true });
          await click(middle);
          const [after] = molecules(current());
          expect(after!.atoms, tool).toHaveLength(molecule!.atoms.length);
          expect(after!.bonds.map(({ id, order }) => [id, order]), tool).toEqual(molecule!.bonds.map(({ id }) => [id, id === bond.id ? "double" : "single"]));

          await mount(tool, document);
          await hover(sign);
          expect(highlight(), tool).toEqual({ atomId: nitrogen.id, bond: false });
          await click(sign);
          expect(molecules(current())[0]!.atoms, tool).toHaveLength(molecule!.atoms.length + 1);
          expect(molecules(current())[0]!.bonds.at(-1), tool).toMatchObject({ fromAtomId: nitrogen.id });
        }
      });

      it("the eraser takes the bond there and the N on its +; selection the same", async () => {
        const document = levelBond(), [molecule] = molecules(document), { nitrogen, bond, sign, middle } = parts(molecule!);
        await mount("tool.eraser", document);
        await click(middle);
        const left = molecules(current()).flatMap(({ atoms, bonds }) => [...atoms.map(({ element }) => element), ...bonds.map(({ id }) => id)]);
        expect(left).toContain("N");
        expect(left).not.toContain(bond.id);
        await mount("tool.eraser", document);
        await click(sign);
        expect(molecules(current()).flatMap(({ atoms }) => atoms.map(({ element }) => element))).not.toContain("N");

        const selected = () => window.__CHEMDRAFT_AGENT__!.snapshot().selectedNativeMoleculePart;
        const unselected = selectDocumentObjects(document, document.pages[0].id, []);
        await mount("tool.select", unselected);
        await click(middle);
        expect(selected()).toMatchObject({ kind: "bond", bondId: bond.id });
        await mount("tool.select", unselected);
        await click(sign);
        expect(selected()).toMatchObject({ kind: "atom", atomId: nitrogen.id });
      });
    });
  });

  /** The bonds of the ring shown before the click, and of the one the click added to `before`. */
  const ringLines = () => [...container.querySelectorAll(".native-template-ghost-bond")].map((line) =>
    ["x1", "y1", "x2", "y2"].map((name) => Number(line.getAttribute(name))));
  const addedLines = (before: MoleculeObject) => {
    const { atoms, bonds } = molecules(current())[0]!;
    const at = (id: string) => atoms.find((candidate) => candidate.id === id)!;
    return bonds.slice(before.bonds.length).map(({ fromAtomId, toAtomId }) =>
      [at(fromAtomId).x, at(fromAtomId).y, at(toAtomId).x, at(toAtomId).y]);
  };

  it("the ring shown is the ring a click there places, everywhere on the atom and its letters", async () => {
    const document = pasted(amine);
    const [molecule] = molecules(document);
    const { atom, left, right, top, bottom } = labelOf(molecule!);
    const onAtom = [0, 45, 90, 135, 180, 225, 270, 315].flatMap((degrees) => [4, 7.8].map((radius) =>
      plus(atom, radius * Math.cos(degrees * Math.PI / 180), radius * Math.sin(degrees * Math.PI / 180))));
    const onLetters = letterPoints(molecule!).filter((point) => point.x > left && point.x < right && point.y > top && point.y < bottom);
    const points = [plus(atom, -17, 0), plus(atom, -6, 5), ...onAtom, ...onLetters];
    let placed: MoleculeObject | undefined;
    for (const tool of ["tool.cyclohexane", "tool.chairCyclohexaneA"]) {
      placed = undefined;
      for (const [index, point] of points.entries()) {
        const name = `${tool} at ${point.x - atom.x}, ${point.y - atom.y}`;
        await mount(tool, document, 400);
        // From somewhere else on the atom, or on its letters.
        await hover(points[(index + points.length - 1) % points.length]!);
        await hover(point);
        expect(highlight().atomId, name).toBe(atom.id);
        const shown = ringLines();
        await click(point);
        const [after] = molecules(current());
        expect(addedLines(molecule!), name).toEqual(shown);
        placed ??= after;
        expect(after, name).toEqual(placed);
      }
    }
  });

  it("the ring shown at the middle of a bond under two labels is the one placed, on whichever side of the bond the pointer ends", async () => {
    const document = pasted("NN");
    const [molecule] = molecules(document);
    const rings: number[][][] = [];
    // One point on each side of the bond, within 3 px of its middle. (301, 302), the mirror of the first, is blank paper beside
    // the part of the bond a label covers, which takes nothing of it (`withBlankPaperBondRule`).
    const sides = [{ x: 299, y: 298 }, { x: 300, y: 302 }] as const;
    for (const [from, to] of [[sides[0], sides[1]], [sides[1], sides[0]]] as const) {
      await mount("tool.cyclohexane", document);
      await hover(from);
      await hover(to);
      expect(highlight()).toEqual({ atomId: undefined, bond: true });
      rings.push(ringLines());
      await click(to);
      expect(molecules(current())).toHaveLength(1);
      expect(addedLines(molecule!)).toEqual(rings.at(-1));
    }
    expect(rings[0]).not.toEqual(rings[1]);
  });

  it("a move over the letters of a large molecule does not go through its bonds once for each of its atoms", async () => {
    // One chain of 500 atoms, back and forth over the page, every fourth of them a nitrogen.
    const atoms = Array.from({ length: 500 }, (_, index) => {
      const row = Math.floor(index / 25), column = row % 2 === 0 ? index % 25 : 24 - index % 25;
      return { id: `a${index}`, element: index % 4 === 3 ? "N" : "C", formalCharge: 0, x: 60 + column * 17, y: 80 + row * 17 };
    });
    const bonds = atoms.slice(1).map((atom, index) => ({ id: `b${index}`, fromAtomId: atoms[index]!.id, toAtomId: atom.id, order: "single" as const }));
    const start = pasted("CN");
    const document = change(start, molecules(start)[0]!.id, { x: 40, y: 60, width: 448, height: 363, atoms, bonds } as Partial<MoleculeObject>);
    const [molecule] = molecules(document);
    const { atom, label, left } = labelOf({ ...molecule!, atoms: molecule!.atoms.slice(-2), bonds: molecule!.bonds.slice(-1) });
    expect([atom.id, label]).toEqual(["a499", "H2N"]);
    await mount("tool.bond", document);
    await hover({ x: left + 1, y: atom.y });
    // Every pass over the molecule's bonds during one more move, by whichever array method.
    const drawnBonds = molecules(current())[0]!.bonds;
    let passes = 0;
    const methods = ["some", "every", "find", "filter", "map", "flatMap", "forEach", "reduce", "values"] as const;
    const plain = methods.map((name) => Object.getOwnPropertyDescriptor(Array.prototype, name)!);
    methods.forEach((name, index) => Object.defineProperty(Array.prototype, name, { ...plain[index], value(this: unknown, ...input: unknown[]) {
      if (this === drawnBonds) passes += 1;
      return plain[index]!.value.apply(this, input);
    } }));
    try {
      await hover({ x: left + 2, y: atom.y });
    } finally {
      methods.forEach((name, index) => Object.defineProperty(Array.prototype, name, plain[index]!));
    }
    expect(highlight()).toEqual({ atomId: atom.id, bond: false });
    expect(container.querySelector(".native-bond-growth-preview")).not.toBeNull();
    // It was one pass for each atom in each direction tried: 4,501.
    expect(passes).toBeGreaterThan(0);
    expect(passes).toBeLessThan(200);
  });

  it("a label's padding is no part of its letters, in a font this app has no metrics for either", async () => {
    const plain = pasted(amine);
    const document = change(plain, molecules(plain)[0]!.id, {
      style: { ...molecules(plain)[0]!.style, atomLabelFontFamily: "Times New Roman", atomLabelPaddingPx: 8 }
    } as Partial<MoleculeObject>);
    const [molecule] = molecules(document);
    const [plan] = planMoleculeAtomLabels(molecule!);
    const { x, y, height } = plan!.layout.bounds;
    const { anchor, atom } = plan!;
    const padded = { left: anchor.x + x, top: anchor.y + y, bottom: anchor.y + y + height };
    for (const tool of ["tool.bond", "tool.chain", "tool.cyclohexane"]) {
      // Inside the padding, off the letters: the press stays a drawing of its own.
      for (const point of [{ x: padded.left + 5, y: atom.y }, { x: padded.left + 12, y: padded.top + 5 }, { x: padded.left + 12, y: padded.bottom - 5 }]) {
        await mount(tool, document);
        await hover(point);
        expect(highlight()).toEqual({ atomId: undefined, bond: false });
        await click(point);
        expect(molecules(current())).toHaveLength(2);
      }
      // On the letters just inside it: the atom.
      await mount(tool, document);
      await hover({ x: padded.left + 9, y: atom.y });
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      await click({ x: padded.left + 9, y: atom.y });
      expect(molecules(current())).toHaveLength(1);
    }
  });

  // The letters belong to the atom for the drawing tools, Select, Lasso, Direct Edit and the eraser. For the mark and
  // text tools everything here is as it was before they did.
  describe("with the other tools and the hover keys", () => {
    /** The NH2 at the right end of its chain: a point on its H, clear of everything, and one on the N over the bond's end. */
    const setUp = () => {
      const document = pasted("NC/C=C/C");
      const [molecule] = molecules(document);
      const { atom, left, right } = labelOf(molecule!);
      return { document, molecule: molecule!, atom, onH: { x: right - 6, y: atom.y - 2 }, overBond: { x: left + 1.5, y: atom.y } };
    };
    const key = (value: string) => act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
    });

    const selectedPart = () => window.__CHEMDRAFT_AGENT__!.snapshot().selectedNativeMoleculePart;

    it("Select: the H lights and picks its atom, also where a bond's catcher lies under a letter", async () => {
      const { document, molecule, atom, onH, overBond } = setUp();
      // Nothing selected, so a click picks the atom (on an atom of a selected molecule it keeps the whole molecule).
      await mount("tool.select", selectDocumentObjects(document, document.pages[0].id, []));
      // New: for Select a label's letters are their atom, so the H is lit and picked as the N.
      await hover(onH);
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      await click(onH);
      expect(selectedPart()).toEqual({ objectId: molecule.id, kind: "atom", atomId: atom.id });
      // New: the N over the bond's end is a letter too, so it is the atom there and not the bond.
      await hover(overBond);
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      expect(molecules(current())).toEqual([molecule]);
      const covered = bondUnderLetters();
      await mount("tool.select", selectDocumentObjects(covered.document, covered.document.pages[0].id, []));
      await hover(covered.point);
      // New: the point is on a letter of the NH2, so the atom is lit and picked, not the bond under it.
      expect(highlight()).toEqual({ atomId: covered.atom.id, bond: false });
      await click(covered.point);
      expect(selectedPart()).toEqual({ objectId: covered.molecule.id, kind: "atom", atomId: covered.atom.id });
      expect(molecules(current())).toEqual([covered.molecule]);
    });

    it("Eraser: the H erases its atom, also where a bond's catcher lies under a letter", async () => {
      const { document, atom, onH } = setUp();
      const atomIds = () => molecules(current()).flatMap((candidate) => candidate.atoms.map((each) => each.id));
      await mount("tool.eraser", document);
      // New: for the eraser a label's letters are their atom.
      await click(onH);
      expect(atomIds()).not.toContain(atom.id);
      const covered = bondUnderLetters();
      await mount("tool.eraser", covered.document);
      // New: the letter takes the press from the bond under it, which is not one of that atom's and stays.
      await click(covered.point);
      expect(atomIds()).not.toContain(covered.atom.id);
      expect(molecules(current()).flatMap((candidate) => candidate.bonds.map((bond) => bond.id))).toContain(covered.bond.id);
    });

    it.each([["tool.plus", { kind: "charge", charge: 1 }], ["tool.lonePair", { kind: "lone-pair" }]] as const)(
      "%s: a mark at the pointer, not one placed on the atom", async (tool, spec) => {
        const { document, onH } = setUp();
        await mount(tool, document);
        await hover(onH);
        expect(highlight()).toEqual({ atomId: undefined, bond: false });
        await click(onH);
        const mark = (from: ChemDraftDocument) => from.pages[0].objects.filter((object) => object.type === "electron-mark")
          .map(({ x, y, width, height }) => ({ x, y, width, height }));
        expect(mark(current())).toHaveLength(1);
        expect(mark(current())).toEqual(mark(applyChargeToolAtPoint(document, spec, onH)));
      });

    it("Text: a new text box, not the label's editor", async () => {
      const { document, molecule, onH } = setUp();
      await mount("tool.text", document);
      await click(onH);
      expect(container.querySelector("[data-atom-label-editor]")).toBeNull();
      expect(current().pages[0].objects.map((object) => object.type)).toEqual(["molecule", "text"]);
      expect(molecules(current())).toEqual([molecule]);
    });

    it("the keys over the letters, with a bond tool in hand, act on the atom lit; a bond hit there keeps its own keys", async () => {
      const { document, molecule, atom, onH, overBond } = setUp();
      const elements = (from: MoleculeObject) => from.atoms.map((candidate) => [candidate.id, candidate.element]);
      const relabeled = elements(molecule).map(([id, element]) => [id, id === atom.id ? "O" : element]);
      await mount("tool.bond", document);
      // No atom's circle and no bond there, but the H is lit as the N's: an element key relabels the N, as it does with the
      // pointer on the N (before the letters were lit it relabeled nothing).
      await hover(onH);
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      await key("o");
      expect(molecules(current()).map(elements)).toEqual([relabeled]);
      // The bond's end there: 2 is that bond's key, not the atom's.
      await mount("tool.bond", document);
      await hover(overBond);
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
      await key("2");
      const [after] = molecules(current());
      expect(after!.atoms).toHaveLength(molecule.atoms.length);
      expect(after!.bonds.find((bond) => [bond.fromAtomId, bond.toAtomId].includes(atom.id))!.order).toBe("double");
      // The bond has no key for o, and the atom is the one lit: o is the atom's.
      await mount("tool.bond", document);
      await hover(overBond);
      await key("o");
      expect(molecules(current()).map(elements)).toEqual([relabeled]);
    });

    it("a key that sprouts from the atom lit, or else the selected one, does not follow the arrow the letters show", async () => {
      const { document, atom } = setUp();
      const { right, bottom } = labelOf(molecules(document)[0]!);
      const grown: MoleculeObject[][] = [];
      // Over the 2, low on the right, where the arrow points down (the atom lit, which is the selected one too); and on the
      // empty page (nothing lit: the selected atom).
      for (const point of [{ x: right - 2, y: bottom - 1 }, { x: 500, y: 100 }]) {
        // Nothing selected yet: a click on the atom of a selected molecule keeps the whole molecule.
        await mount("tool.select", selectDocumentObjects(document, document.pages[0].id, []));
        await click(atom);
        await command("tool.bond");
        await hover(point);
        await key("1");
        grown.push(molecules(current()));
      }
      expect(grown[0]![0]!.atoms).toHaveLength(6);
      expect(grown[0]).toEqual(grown[1]);
    });

    it("taking up a tool that reads no letters drops the highlight the letters gave", async () => {
      const { document, atom, onH } = setUp();
      await mount("tool.bond", document);
      await hover(onH);
      expect(highlight().atomId).toBe(atom.id);
      await command("tool.text");
      expect(highlight()).toEqual({ atomId: undefined, bond: false });
      // New: Select reads the letters too, so taking it up keeps the atom lit.
      await mount("tool.bond", document);
      await hover(onH);
      await command("tool.select");
      expect(highlight()).toEqual({ atomId: atom.id, bond: false });
    });
  });
  // A drawing tool lights up the atom whose letters are under the pointer, also where they lie beyond its 8 px circle (the
  // H of an OH or an NH), and a press there starts from that atom. An element key and Backspace act on that atom too, never
  // on another one that is selected. With nothing lit they act on the selected atom, as they always did.
  describe("the keys act on the atom that is lit", () => {
    const key = (value: string) => act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
    });
    const turned = (smiles: string, degrees: number): ChemDraftDocument => {
      const drawn = pasted(smiles);
      return degrees === 0 ? drawn
        : normalizeCommittedDocument(workflow.rotateDocumentObjectsAroundPoint(drawn, [molecules(drawn)[0]!.id], { x: 300, y: 300 }, degrees));
    };
    /** The molecule's one label with an H, and the middle of that H: letter by letter, as the label's runs advance. */
    function hydrogenOf(molecule: MoleculeObject) {
      const plan = planMoleculeAtomLabels(molecule).find((candidate) => /H/.test(candidate.label))!;
      const style = plan.drawingStyle;
      for (const run of plan.layout.runs) {
        const advance = atomLabelRunAdvance(run, style);
        let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
        for (const text of run.text) {
          const letter = { ...run, text, x, textAnchor: "start" as const };
          x += atomLabelRunAdvance(letter, style);
          if (text !== "H") continue;
          const { box } = atomLabelRunClipShapes([letter], style)![0]!;
          const middle = { x: plan.anchor.x + box.x + box.width / 2, y: plan.anchor.y + box.y + box.height / 2 };
          return { atom: plan.atom, label: plan.label, middle };
        }
      }
      throw new Error(`no H drawn on ${plan.label}`);
    }
    const farthest = (molecule: MoleculeObject, from: Point) => molecule.atoms.reduce((far, atom) => gap(atom, from) > gap(far, from) ? atom : far);
    /** What an atom of the drawing now is, as a short word: its element and sign, or `gone`. */
    const atomNow = (id: string) => {
      const atom = molecules(current())[0]?.atoms.find((candidate) => candidate.id === id);
      return atom ? atom.element + (atom.formalCharge ? (atom.formalCharge > 0 ? "+" : "-") : "") : "gone";
    };
    const selectedAtom = () => (window.__CHEMDRAFT_AGENT__!.snapshot().selectedNativeMoleculePart as { atomId?: string } | undefined)?.atomId;

    /**
     * `document` shown, its far atom selected (unless `farSelected` is false), `tool` in hand, and the pointer on the
     * middle of the H of its one label with an H, or at `where` when that is given.
     */
    async function aim(document: ChemDraftDocument, tool: string, { farSelected = true, where }: { farSelected?: boolean; where?: Point } = {}) {
      const [molecule] = molecules(document);
      const { atom, label, middle } = hydrogenOf(molecule!);
      const far = farthest(molecule!, atom);
      // Nothing selected yet: a click on the atom of a selected molecule keeps the whole molecule.
      await mount("tool.select", selectDocumentObjects(document, document.pages[0].id, []));
      if (farSelected) await click(far);
      await command(tool);
      await hover(where ?? middle);
      return { molecule: molecule!, atom, far, label, middle };
    }
    /** The drawing after the same keys with the pointer on the atom itself, inside its circle: what a key does on an atom hovered. */
    async function withPointerOnAtom(document: ChemDraftDocument, tool: string, keys: string[]) {
      const { atom } = await aim(document, tool, { where: hydrogenOf(molecules(document)[0]!).atom });
      expect(highlight().atomId).toBe(atom.id);
      for (const value of keys) await key(value);
      return molecules(current());
    }

    const phenols: Array<[name: string, degrees: number]> = [["phenol at 180 degrees", 180], ["phenol at 270 degrees", 270]];
    const tools = ["tool.bond", "tool.chain", "tool.cyclohexane"];

    it.each(phenols.flatMap(([name, degrees]) => tools.map((tool) => [name, degrees, tool] as const)))(
      "%s, %s: s changes the O, Backspace acts on the O, the far carbon is untouched", async (_name, degrees, tool) => {
        const document = turned("Oc1ccccc1", degrees);
        const { atom, far, molecule } = await aim(document, tool);
        expect(highlight()).toEqual({ atomId: atom.id, bond: false });
        expect(selectedAtom()).toBe(far.id);
        await key("s");
        expect([atomNow(atom.id), atomNow(far.id)], "s").toEqual(["S", "C"]);

        await aim(document, tool);
        await key("Backspace");
        // The O's label is struck; the far carbon, which is selected, is as it was.
        expect(atomNow(atom.id), "Backspace").not.toBe("O");
        expect(atomNow(far.id), "Backspace").toBe("C");
        expect(molecules(current())[0]!.atoms, "Backspace").toHaveLength(molecule.atoms.length);
        expect(molecules(current()), "Backspace").toEqual(await withPointerOnAtom(document, tool, ["Backspace"]));
      });

    // The H of a ring NH: to its right, below it, to its left, above it.
    const pyrroles: Array<[side: string, degrees: number]> = [["right", 0], ["below", 90], ["left", 180], ["above", 270]];
    it.each(pyrroles.flatMap(([side, degrees]) => ["tool.bond", "tool.select"].map((tool) => [side, degrees, tool] as const)))(
      "pyrrole with its H %s of the N, %s: s changes the N, Backspace acts on the N, the far carbon is untouched", async (side, degrees, tool) => {
        const document = turned("c1cc[nH]c1", degrees);
        const plan = planMoleculeAtomLabels(molecules(document)[0]!).find((candidate) => /H/.test(candidate.label))!;
        expect(plan.labelAnchor?.hydrogens ?? "right", side).toBe(side);
        const { atom, far } = await aim(document, tool);
        expect(highlight()).toEqual({ atomId: atom.id, bond: false });
        await key("s");
        expect([atomNow(atom.id), atomNow(far.id)], "s").toEqual(["S", "C"]);

        await aim(document, tool);
        await key("Backspace");
        expect(atomNow(atom.id), "Backspace").not.toBe("N");
        expect(atomNow(far.id), "Backspace").toBe("C");
        expect(molecules(current()), "Backspace").toEqual(await withPointerOnAtom(document, tool, ["Backspace"]));
      });

    describe("two keys in a row, the pointer where it was", () => {
      const cases: Array<[name: string, document: () => ChemDraftDocument, tool: string]> = [
        ["phenol at 180 degrees, bond tool", () => turned("Oc1ccccc1", 180), "tool.bond"],
        ["phenol at 270 degrees, chain tool", () => turned("Oc1ccccc1", 270), "tool.chain"],
        ["phenol at 180 degrees, ring tool", () => turned("Oc1ccccc1", 180), "tool.cyclohexane"],
        ["pyrrole, H right, bond tool", () => turned("c1cc[nH]c1", 0), "tool.bond"],
        ["pyrrole, H below, select tool", () => turned("c1cc[nH]c1", 90), "tool.select"],
        ["pyrrole, H left, bond tool", () => turned("c1cc[nH]c1", 180), "tool.bond"],
        ["pyrrole, H above, select tool", () => turned("c1cc[nH]c1", 270), "tool.select"],
        ["methylamine as H2N, bond tool", () => pasted("CN"), "tool.bond"]
      ];

      it.each(cases)("%s: s then o act on one atom, Backspace twice act on one atom", async (_name, make, tool) => {
        const document = make();
        const { atom, far } = await aim(document, tool);
        expect(highlight().atomId).toBe(atom.id);
        await key("s");
        expect(atomNow(atom.id), "s").toBe("S");
        // The key may have taken the letters the pointer stands on: the atom stays lit and stays the target.
        expect(highlight().atomId, "lit after s").toBe(atom.id);
        await key("o");
        expect([atomNow(atom.id), atomNow(far.id)], "s then o").toEqual(["O", "C"]);

        await aim(document, tool);
        await key("Backspace");
        const struck = molecules(current());
        expect(struck[0]!.atoms, "the first Backspace removes no atom").toHaveLength(molecules(document)[0]!.atoms.length);
        expect(highlight().atomId, "lit after Backspace").toBe(atom.id);
        await key("Backspace");
        expect(atomNow(atom.id), "second Backspace").toBe("gone");
        expect(atomNow(far.id), "second Backspace").toBe("C");
        // As with the pointer on the atom itself.
        expect(molecules(current()), "twice").toEqual(await withPointerOnAtom(document, tool, ["Backspace", "Backspace"]));

        // One undo step for each key.
        await aim(document, tool);
        await key("Backspace");
        await key("Backspace");
        await command("edit.undo");
        expect(molecules(current()), "undo").toEqual(struck);
        await command("edit.undo");
        expect(molecules(current()), "undo twice").toEqual(molecules(document));
      });

      it("the tool changing ends it: the next key acts on the selected atom", async () => {
        const document = turned("Oc1ccccc1", 180);
        const { atom, far } = await aim(document, "tool.bond");
        await key("Backspace");
        expect(highlight().atomId).toBe(atom.id);
        await command("tool.select");
        expect(highlight()).toEqual({ atomId: undefined, bond: false });
        await key("s");
        expect([atomNow(atom.id), atomNow(far.id)]).toEqual([atomNow(atom.id), "S"]);
        expect(atomNow(atom.id)).not.toBe("S");
      });

      it.each(cases.slice(0, 5))("%s: after a move to an empty spot the next key acts on the selected atom", async (_name, make, tool) => {
        const document = make();
        const { atom, far } = await aim(document, tool);
        await key("s");
        expect(atomNow(atom.id)).toBe("S");
        await hover({ x: 650, y: 80 });
        expect(highlight()).toEqual({ atomId: undefined, bond: false });
        await key("o");
        expect([atomNow(atom.id), atomNow(far.id)]).toEqual(["S", "O"]);
      });
    });

    it("a click with the bond tool that adds a bond leaves the molecule selected; Backspace on the lit H acts on its atom", async () => {
      const document = turned("Oc1ccccc1", 180);
      const [molecule] = molecules(document);
      const { atom, middle } = hydrogenOf(molecule!);
      const far = farthest(molecule!, atom);
      await mount("tool.bond", selectDocumentObjects(document, document.pages[0].id, []));
      await click(far);
      const grown = molecules(current())[0]!;
      expect(grown.atoms).toHaveLength(molecule!.atoms.length + 1);
      expect(current().selection.objectIds).toEqual([molecule!.id]);
      await hover(middle);
      expect(highlight().atomId).toBe(atom.id);
      await key("Backspace");
      expect(molecules(current())).toHaveLength(1);
      expect(molecules(current())[0]!.atoms).toHaveLength(grown.atoms.length);
      expect(atomNow(atom.id)).not.toBe("O");
      expect(atomNow(far.id)).toBe("C");
    });

    it("a bond selected instead of an atom: the element key still reaches the lit atom", async () => {
      const document = turned("Oc1ccccc1", 180);
      const [molecule] = molecules(document);
      const { atom, middle } = hydrogenOf(molecule!);
      const far = farthest(molecule!, atom);
      const bond = molecule!.bonds.find((candidate) => candidate.fromAtomId === far.id || candidate.toAtomId === far.id)!;
      await mount("tool.select", selectDocumentObjects(document, document.pages[0].id, []));
      await click(middleOf(molecule!, bond.id));
      expect(container.querySelector(`[data-selected-native-bond-id="${bond.id}"]`)).not.toBeNull();
      await command("tool.bond");
      await hover(middle);
      await key("s");
      expect([atomNow(atom.id), atomNow(far.id)]).toEqual(["S", "C"]);
    });

    it("the other atom keys too: a charge, a bond grown, a label typed", async () => {
      const document = turned("Oc1ccccc1", 180);
      const { atom, far } = await aim(document, "tool.bond");
      const before = molecules(current())[0]!;
      await key("+");
      expect([atomNow(atom.id), atomNow(far.id)], "+").toEqual(["O+", "C"]);

      await aim(document, "tool.bond");
      await key("1");
      const grown = molecules(current())[0]!;
      expect(grown.atoms, "1").toHaveLength(before.atoms.length + 1);
      expect(grown.bonds.slice(before.bonds.length).flatMap((bond) => [bond.fromAtomId, bond.toAtomId]), "1").toContain(atom.id);
      expect(atomNow(far.id), "1").toBe("C");
      expect(grown.bonds.filter((bond) => [bond.fromAtomId, bond.toAtomId].includes(far.id)), "1").toHaveLength(
        before.bonds.filter((bond) => [bond.fromAtomId, bond.toAtomId].includes(far.id)).length);

      // m: the label Me, as it is typed on the O.
      await aim(document, "tool.bond");
      await key("m");
      const typedOnO = commitNativeAtomLabelTarget(document, { objectId: before.id, kind: "atom", atomId: atom.id, distanceToPointer: 0 }, "Me");
      expect(typedOnO.refusal).toBeUndefined();
      expect(molecules(current())[0]!.atoms, "m").toEqual(molecules(typedOnO.document)[0]!.atoms);
      expect(molecules(current())[0]!.atoms.find((candidate) => candidate.id === far.id), "m").toEqual(before.atoms.find((candidate) => candidate.id === far.id));
    });

    describe("nothing lit: the selected atom, as before", () => {
      it("the pointer on an empty spot", async () => {
        const document = turned("Oc1ccccc1", 180);
        const { atom, far } = await aim(document, "tool.bond", { where: { x: 650, y: 80 } });
        expect(highlight()).toEqual({ atomId: undefined, bond: false });
        await key("s");
        expect([atomNow(atom.id), atomNow(far.id)]).toEqual(["O", "S"]);
        await key("Backspace");
        expect(atomNow(far.id)).not.toBe("S");
        expect(atomNow(atom.id)).toBe("O");
      });

      it("the select tool on the H of phenol at 180 degrees, which lights its O", async () => {
        const document = turned("Oc1ccccc1", 180);
        const { atom, far } = await aim(document, "tool.select");
        // New: for Select the H is its O, so the O is lit and the key reaches it, not the selected atom.
        expect(highlight()).toEqual({ atomId: atom.id, bond: false });
        await key("s");
        expect([atomNow(atom.id), atomNow(far.id)]).toEqual(["S", "C"]);
      });
    });

    it("one undo step for a key on the lit atom, which restores the drawing exactly", async () => {
      const document = turned("Oc1ccccc1", 180);
      await aim(document, "tool.bond");
      const before = molecules(current());
      await key("s");
      expect(molecules(current())).not.toEqual(before);
      await command("edit.undo");
      expect(molecules(current())).toEqual(before);
      expect(undoable()).toBe(false);
      await command("edit.redo");
      expect(atomNow(hydrogenOf(before[0]!).atom.id)).toBe("S");
    });
  });
});
