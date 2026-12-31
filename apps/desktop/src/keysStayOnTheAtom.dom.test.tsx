// @vitest-environment jsdom
// After a key has acted on the atom under the pointer, that atom stays the target of the next key, and stays lit, until the
// pointer moves (by one pixel), the tool changes, or undo, redo or history navigation runs: also where its new label no
// longer reaches the pointer, and whatever the pointer hits then. A bond's hit reaches a fixed distance on the screen, so at
// 75% zoom and below it reaches farther on the page, and the edge of the H of an NH is near one of the atom's bonds as soon
// as the label is struck. Gone, the atom leaves nothing as the target, never the bond or atom that lies under the pointer.
//
// These go through the page's own pointer handlers and the window's key handler, as labelPressTarget.dom.test.tsx does.
// One window is mounted for a drawing, a tool and a zoom, and each point goes through it, the drawing put back by undo.
// Time: a key that commits costs about 7 ms and an undo about 8, so every key at every point of every run would take some
// 15 seconds here, and the file may take 10 (GitHub's runner is six times slower and stops a file that computes for a minute).
// Backspace, Backspace runs at every point of every run. The other keys run at two points of a run (see `drive`), in the
// runs at 50% and 75% for pyrrole and at 75% for the other labels: those are the zooms where a bond is within reach of the H.
// At 100% and 200%, and at 50% for the other labels, only Backspace runs.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import type { ChemDraftDocument, MoleculeObject, Point } from "@chemdraft/chem-core";
import { STORED_MODEL_HIT_SCREEN_PX } from "@chemdraft/document-workflow-core";
import { hitToleranceForScale, nativeMoleculeCanvasHoverTarget } from "./interaction/hitTest";
import { pointerPart, resolvePointer } from "./interaction/pointerResolver";
import { MainWindow } from "./MainWindow";
import * as workflow from "./documentWorkflow";
import { createPhase4Document, insertSmilesMolecule, normalizeCommittedDocument, selectDocumentObjects } from "./documentWorkflow";
import { letterInk } from "./testSupport/letterInk";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const molecules = (document: ChemDraftDocument) =>
  document.pages[0].objects.filter((object): object is MoleculeObject => object.type === "molecule");
const gap = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y);
const touches = (bond: MoleculeObject["bonds"][number], atomId: string) => bond.fromAtomId === atomId || bond.toAtomId === atomId;

/** The drawing of `smiles` as a paste makes it, centered at (300, 300), selected, turned by `degrees` around that point. */
function drawn(smiles: string, degrees = 0): ChemDraftDocument {
  const pasted = normalizeCommittedDocument(
    insertSmilesMolecule(createPhase4Document("Keys stay"), { x: 300, y: 300 }, oclAdapter.depictSmiles2D(smiles), smiles));
  return degrees === 0 ? pasted : normalizeCommittedDocument(
    workflow.rotateDocumentObjectsAroundPoint(pasted, [molecules(pasted)[0]!.id], { x: 300, y: 300 }, degrees));
}

/** The molecule's one atom whose label has an H, and the ink box of that H. */
function hydrogenOf(molecule: MoleculeObject) {
  const ink = letterInk(molecule).filter((glyph) => glyph.text === "H");
  expect(ink, "one H drawn").toHaveLength(1);
  const [box] = ink;
  return { atom: molecule.atoms.find((candidate) => candidate.id === box!.atomId)!, box: box! };
}

const farthest = (molecule: MoleculeObject, from: Point) =>
  molecule.atoms.reduce((far, atom) => gap(atom, from) > gap(far, from) ? atom : far);

interface Box { x: number; y: number; width: number; height: number }
/** The middle and the four corners (10%, 90%) of a box, or two opposite corners of it. */
const fivePoints = ({ x, y, width, height }: Box): Point[] =>
  [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].map(([along, down]) => ({ x: x + width * along!, y: y + height * down! }));
const twoPoints = (box: Box) => [fivePoints(box)[1]!, fivePoints(box)[4]!];

interface Drawing {
  name: string;
  make: () => ChemDraftDocument;
  points: (box: Box) => Point[];
  /** The tools, and the zooms in percent, it runs with. */
  tools: string[];
  zooms: number[];
  /** The zooms at which the other keys run too, and whether a bond is under the pointer at 75% once the label is struck. */
  keysAt: number[];
  faultAt75: boolean;
}
const drawings: Drawing[] = [
  { name: "pyrrole, H right of the N", make: () => drawn("c1cc[nH]c1", 0), points: fivePoints, tools: ["tool.bond"], zooms: [50, 75, 100, 200], keysAt: [50, 75], faultAt75: true },
  { name: "pyrrole, H below the N", make: () => drawn("c1cc[nH]c1", 90), points: fivePoints, tools: ["tool.bond", "tool.select"], zooms: [50, 75, 100, 200], keysAt: [50, 75], faultAt75: true },
  { name: "diethylamine", make: () => drawn("CCNCC", 0), points: twoPoints, tools: ["tool.bond"], zooms: [50, 75], keysAt: [75], faultAt75: true },
  { name: "diethylamine turned 90 degrees", make: () => drawn("CCNCC", 90), points: twoPoints, tools: ["tool.bond"], zooms: [50, 75], keysAt: [75], faultAt75: true },
  { name: "piperidinium", make: () => drawn("C1CC[NH2+]CC1", 0), points: twoPoints, tools: ["tool.bond"], zooms: [50, 75], keysAt: [75], faultAt75: false },
  { name: "phenol at 180 degrees", make: () => drawn("Oc1ccccc1", 180), points: twoPoints, tools: ["tool.bond"], zooms: [50, 75], keysAt: [75], faultAt75: true }
];

describe("a key leaves the atom it acted on the target of the next key", () => {
  let root: Root;
  let container: HTMLDivElement;
  let captured: Element | undefined;
  let scale = 1;
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;
  let descriptors: Array<PropertyDescriptor | undefined>;

  beforeEach(() => {
    captured = undefined;
    scale = 1;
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

  afterEach(async () => {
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
    // A pause for the event loop, so that the runner does not stop a file that computes for a minute without one.
    await new Promise<void>((resolve) => { setImmediate(resolve); });
  });

  const current = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const command = (id: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
  const page = () => container.querySelector<HTMLElement>(".page")!;
  const key = (value: string) => act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));
  });
  const selectedAtom = () => (window.__CHEMDRAFT_AGENT__!.snapshot().selectedNativeMoleculePart as { atomId?: string } | undefined)?.atomId;

  let mounts = 0;
  async function mount(tool: string, initialDocument: ChemDraftDocument, percent = 100) {
    captured = undefined;
    scale = 1;
    await act(async () => root.render(createElement(MainWindow, {
      key: `mount-${++mounts}`, initialDocument, initialActiveToolCommandId: tool, initialCrosshairsVisible: false,
      initialRulersVisible: false, initialPaletteMode: "hidden", nativePalette: true
    })));
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 792 * scale, bottom: 612 * scale,
        width: 792 * scale, height: 612 * scale, toJSON: () => ({}) });
    }
    if (percent !== 100) {
      await command(`view.zoomPercent.${percent}`);
      scale = percent / 100;
    }
  }

  /** The element the browser gives a press at `point`: an atom's or a bond's catcher, else the page. */
  function elementAt(point: Point): Element {
    const number = (element: Element, name: string) => Number(element.getAttribute(name));
    const catches = (element: Element) => {
      if (element.tagName === "circle") return gap(point, { x: number(element, "cx"), y: number(element, "cy") }) <= number(element, "r");
      if (element.tagName === "rect") {
        const x = number(element, "x"), y = number(element, "y");
        return point.x >= x && point.x <= x + number(element, "width") && point.y >= y && point.y <= y + number(element, "height");
      }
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

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point) {
    const target = captured ?? elementAt(point);
    await act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointermove" && !captured ? 0 : 1,
        clientX: point.x * scale, clientY: point.y * scale });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
  }
  const hover = (point: Point) => pointer("pointermove", point);
  async function click(point: Point) {
    await pointer("pointerdown", point);
    await pointer("pointerup", point);
  }

  /** The atom ringed on the canvas, and whether a bond is lit. */
  const highlight = () => {
    const [circle] = container.querySelectorAll<SVGCircleElement>(".native-atom-hover");
    const wrapper = circle?.closest("[data-object-chrome], [data-object-id]");
    const objectId = wrapper?.getAttribute("data-object-chrome") ?? wrapper?.getAttribute("data-object-id");
    const molecule = molecules(current()).find((candidate) => candidate.id === objectId);
    const atom = circle && molecule?.atoms.find((candidate) =>
      gap(candidate, { x: molecule.x + Number(circle.getAttribute("cx")), y: molecule.y + Number(circle.getAttribute("cy")) }) < 0.01);
    return { atomId: atom?.id, bond: container.querySelector(".native-bond-hover") !== null };
  };
  /** What the canvas lights where the pointer is taken to hit `target`. */
  const litBy = (target: workflow.NativeMoleculeDeleteTarget | undefined) =>
    ({ atomId: target?.kind === "atom" ? target.atomId : undefined, bond: target?.kind === "bond" });
  const only = () => molecules(current())[0]!;
  /** An atom of the drawing as a short word: its element and sign, or `gone`. */
  const atomNow = (id: string) => {
    const atom = molecules(current())[0]?.atoms.find((candidate) => candidate.id === id);
    return atom ? atom.element + (atom.formalCharge ? (atom.formalCharge > 0 ? "+" : "-") : "") : "gone";
  };
  /** The element an atom of the drawing now is, whatever its charge. */
  const elementNow = (id: string) => molecules(current())[0]?.atoms.find((candidate) => candidate.id === id)?.element ?? "gone";

  /** Undo back through `states` (the drawing after each change, the first being the start): one step each, restoring it exactly. */
  async function undoThrough(states: MoleculeObject[][], name: string) {
    for (let step = states.length - 1; step > 0; step--) {
      await command("edit.undo");
      expect(molecules(current()), `${name}: undo ${states.length - step}`).toEqual(states[step - 1]);
    }
  }

  /**
   * The keys of the rule at the points of the H, with `tool` in hand, the far atom selected and the pointer on the point.
   * Backspace, Backspace goes through every point. With `keys`, the other keys go through two of them: one where `1` is
   * for the atom and no bond is hit to begin with (`growthPoint`), and the first point where a bond lies within the bond's
   * reach once the label is struck (`bondPoint`: the points the fault is at, or the first point where there is none).
   * Returns the points that have such a bond.
   */
  async function drive(spec: Drawing, tool: string, percent: number, keys: boolean) {
    const drawing = spec.make();
    const [molecule] = molecules(drawing);
    const { atom, box } = hydrogenOf(molecule!);
    const far = farthest(molecule!, atom);
    const tolerance = hitToleranceForScale(percent / 100);
    // Where a bond lies within the bond's reach of a point once the label is struck, which is what the pointer hits then.
    const struckDrawing = workflow.applyNativeAtomLabelClearTarget(drawing, { objectId: molecule!.id, kind: "atom", atomId: atom.id, distanceToPointer: 0 });
    const bondAfterStrike = (point: Point) => nativeMoleculeCanvasHoverTarget(struckDrawing, point, undefined, tolerance)?.kind === "bond";
    // A key that atoms and bonds share goes to the bond where the pointer also hits one.
    const bondAtStart = (point: Point) => nativeMoleculeCanvasHoverTarget(drawing, point, undefined, tolerance)?.kind === "bond";
    const points = spec.points(box);
    const faulty = points.filter(bondAfterStrike);
    const bondPoint = keys ? faulty[0] ?? points[0] : undefined;
    const growthPoint = keys && tool === "tool.bond" ? points.find((point) => !bondAtStart(point)) : undefined;
    // The growth first, which loses the selected atom, so that the atom is selected again once, before the others.
    const order = [...new Set([growthPoint, bondPoint, ...points].filter((point): point is Point => point !== undefined))];

    // Nothing selected yet: a click on an atom of a selected molecule keeps the whole molecule.
    await mount("tool.select", selectDocumentObjects(drawing, drawing.pages[0].id, []), percent);
    await click(far);
    expect(selectedAtom(), "the far atom is selected").toBe(far.id);
    await command(tool);
    const start = molecules(current());
    const farBefore = start[0]!.atoms.find((candidate) => candidate.id === far.id)!;
    const untouched = start[0]!.bonds.filter((bond) => !touches(bond, atom.id));
    const element = atomNow(atom.id);
    const lit = { atomId: atom.id, bond: false };

    for (const point of order) {
      const name = `${spec.name}, ${tool}, ${percent}% at ${(point.x - atom.x).toFixed(1)}, ${(point.y - atom.y).toFixed(1)}`;
      // Between the keys: the atom is lit, nothing else is, the far atom is as it was, and no bond of the drawing changed.
      const stays = (when: string, bonds = start[0]!.bonds) => {
        expect(highlight(), `${name}: lit ${when}`).toEqual(lit);
        expect(only().atoms.find((candidate) => candidate.id === far.id), `${name}: the far atom ${when}`).toEqual(farBefore);
        expect(only().bonds, `${name}: bonds ${when}`).toEqual(bonds);
      };
      /** The pointer on the point; with the far atom selected, where that is what the keys must not act on. */
      const begin = async (withFar: boolean) => {
        if (withFar && selectedAtom() !== far.id) {
          // Undo gives the drawing back, not the selection of an atom: select it again, as a click on it does.
          await command("tool.select");
          await click({ x: 650, y: 80 });
          await click(far);
          await command(tool);
        }
        if (withFar) expect(selectedAtom(), `${name}: the far atom is selected`).toBe(far.id);
        await hover(point);
        expect(highlight(), `${name}: lit to begin with`).toEqual(lit);
      };

      // 1, then s, with the bond tool: the atom that grew the bond becomes S.
      if (point === growthPoint) {
        await begin(true);
        await key("1");
        const grown = molecules(current());
        const added = grown[0]!.bonds.filter((bond) => !start[0]!.bonds.some((candidate) => candidate.id === bond.id));
        expect(grown[0]!.atoms, `${name}: 1 grows an atom`).toHaveLength(start[0]!.atoms.length + 1);
        expect(added.map((bond) => touches(bond, atom.id)), `${name}: 1 grows a bond from the atom`).toEqual([true]);
        const end = added[0]!.fromAtomId === atom.id ? added[0]!.toAtomId : added[0]!.fromAtomId;
        stays("after 1", grown[0]!.bonds);
        await key("s");
        expect(elementNow(atom.id), `${name}: s on the atom that grew the bond`).toBe("S");
        expect(elementNow(end), `${name}: the new atom`).toBe("C");
        stays("after s", grown[0]!.bonds);
        await undoThrough([start, grown, molecules(current())], name);
        expect(molecules(current()), `${name}: undone`).toEqual(start);
      }

      if (point === bondPoint) {
        // s, o, s: the same atom each time.
        await begin(true);
        const typed = [start];
        for (const [step, letter] of (["s", "o", "s"] as const).entries()) {
          await key(letter);
          expect(elementNow(atom.id), `${name}: ${["s", "o", "s"].slice(0, step + 1).join(", ")}`).toBe(["S", "O", "S"][step]);
          stays(`after ${letter}`);
          typed.push(molecules(current()));
        }
        await undoThrough(typed, name);
        expect(molecules(current()), `${name}: undone`).toEqual(start);

        // Backspace, a pointer move of one pixel, then a key: what is lit is what the pointer hits, and the key acts on it.
        await begin(true);
        await key("Backspace");
        const struck = molecules(current());
        stays("after Backspace, before the pointer moves");
        const moved = { x: point.x + 1 / scale, y: point.y };
        await hover(moved);
        const surface = elementAt(moved);
        const hit = nativeMoleculeCanvasHoverTarget(current(), moved, surface, tolerance);
        // The drawing tools take an atom by its letters, or by its charge sign, before a bond; the Select tool takes what the
        // pointer resolver names at the point, on the surface the event reached and at the zoom shown.
        const target = tool === "tool.bond"
          ? workflow.nativeLabelPressTarget(current().pages[0], moved, hit, STORED_MODEL_HIT_SCREEN_PX) ?? hit
          : pointerPart(resolvePointer({ document: current(), point: moved, scale, tool: "select", surface }));
        expect(highlight(), `${name}: lit after a move of one pixel`).toEqual(litBy(target));
        await key(target?.kind === "bond" ? "b" : "s");
        const keyed = molecules(current());
        if (target?.kind === "bond") {
          const changed = keyed[0]!.bonds.filter((bond) => JSON.stringify(bond) !== JSON.stringify(struck[0]!.bonds.find((other) => other.id === bond.id)));
          expect(changed.map((bond) => bond.id), `${name}: the key acts on the bond lit`).toEqual([target.bondId]);
          expect(keyed[0]!.atoms, `${name}: no atom changes`).toEqual(struck[0]!.atoms);
        } else {
          // An atom lit, or nothing under the pointer, where the selected atom is the target, as it always was.
          expect(elementNow(target?.kind === "atom" ? target.atomId : far.id), `${name}: the key acts on the atom lit`).toBe("S");
        }
        await undoThrough([start, struck, keyed], name);
        expect(molecules(current()), `${name}: undone`).toEqual(start);
      }

      // Backspace, Backspace: the label goes, then the atom. No bond that does not end at the atom changes. The forward Delete
      // key does the same, and goes through the points that come second and fourth in a run, where nothing else runs.
      const erase = point !== bondPoint && points.indexOf(point) % 2 === 1 ? "Delete" : "Backspace";
      await begin(point === bondPoint);
      await key(erase);
      const struck = molecules(current());
      expect(atomNow(atom.id), `${name}: the first ${erase} strikes the label`).not.toBe(element);
      expect(struck[0]!.atoms, `${name}: the first ${erase} removes no atom`).toHaveLength(start[0]!.atoms.length);
      stays(`after the first ${erase}`);
      expect(nativeMoleculeCanvasHoverTarget(current(), point, elementAt(point), tolerance)?.kind === "bond", `${name}: a bond under the pointer`)
        .toBe(bondAfterStrike(point));
      await key(erase);
      const removed = molecules(current());
      expect(atomNow(atom.id), `${name}: the second ${erase} removes the atom`).toBe("gone");
      expect(removed[0]!.bonds, `${name}: no other bond changes`).toEqual(untouched);
      expect(removed[0]!.atoms.find((candidate) => candidate.id === far.id), `${name}: the far atom is as it was`).toEqual(farBefore);
      expect(highlight(), `${name}: nothing lit after the second ${erase}`).toEqual({ atomId: undefined, bond: false });
      const stepsBack = [start, struck, removed];
      if (point === bondPoint) {
        // The third acts on nothing under the pointer, so no atom or bond near it changes by it: it does what it does at an
        // empty spot. With the molecule selected, and the atom of it that was selected gone with the second Backspace, that is
        // to delete the molecule, as it did before the aim was kept (the runs of piperidinium, where no bond lies near, pass without it).
        await key("Backspace");
        const third = molecules(current());
        expect(third, `${name}: the third Backspace deletes what is selected`).toEqual([]);
        await command("edit.undo");
        expect(molecules(current()), `${name}: undo of the third`).toEqual(removed);
        await hover({ x: 650, y: 80 });
        await key("Backspace");
        expect(molecules(current()), `${name}: the same at an empty spot`).toEqual(third);
        stepsBack.push(third);
      }
      await undoThrough(stepsBack, name);
      expect(molecules(current()), `${name}: undone`).toEqual(start);
    }
    return { faulty };
  }

  const runs = drawings.flatMap((spec) => spec.tools.flatMap((tool) => spec.zooms.map((percent) => [spec, tool, percent] as const)));
  it.each(runs.map(([spec, tool, percent]) => [`${spec.name}, ${tool}, ${percent}%`, spec, tool, percent] as const))(
    "%s", async (_name, spec, tool, percent) => {
      const { faulty } = await drive(spec, tool, percent, spec.keysAt.includes(percent));
      // The test tests the fault: at 75% the bond's reach lies over the H, and a bond is under the pointer once the label is struck.
      if (percent === 75 && spec.faultAt75) expect(faulty.length, "points with a bond under the pointer once the label is struck").toBeGreaterThan(0);
    });
});
