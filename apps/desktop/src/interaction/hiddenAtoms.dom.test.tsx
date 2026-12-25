// @vitest-environment jsdom

// No drawing tool leaves an atom hidden on another atom or in the middle of a bond (the formula would count
// carbons the drawing does not show). The bond tool's click, the chain tool and the flexible chain tool,
// each by the coordinates that used to do it, in the preview and in the result.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as oclAdapter from "@chemdraft/ocl-adapter";
import { distanceToSegment } from "@chemdraft/layout-engine";
import { applyPatch, type ChemDraftDocument, type MoleculeObject, type Point } from "@chemdraft/chem-core";
import { MainWindow } from "../MainWindow";
import {
  createPhase4Document,
  getSelectedMolecule,
  insertSmilesMolecule,
  normalizeCommittedDocument
} from "../documentWorkflow";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const L = 22;
// A new atom this close to an atom or a bond lies on it: 20% of a bond length.
const hiddenWithin = L * 0.2;
const step = L * Math.cos(Math.PI / 6);
const molecules = (document: ChemDraftDocument) =>
  document.pages[0].objects.filter((object): object is MoleculeObject => object.type === "molecule");
const polar = (origin: Point, degrees: number, length: number): Point => ({
  x: origin.x + Math.cos(degrees * Math.PI / 180) * length,
  y: origin.y + Math.sin(degrees * Math.PI / 180) * length
});
const positions = (document: ChemDraftDocument) => molecules(document).map(molecule => molecule.atoms.map(({ x, y }) => ({ x, y })));

/** `document` with `smiles` drawn on it, its atoms (in SMILES order) at `points`; the new molecule is selected. */
function drawn(document: ChemDraftDocument, smiles: string, points: Point[]): ChemDraftDocument {
  const inserted = insertSmilesMolecule(document, { x: 300, y: 300 }, oclAdapter.depictSmiles2D(smiles), smiles);
  const initial = getSelectedMolecule(inserted)!;
  return normalizeCommittedDocument(applyPatch(inserted, {
    op: "updateObject", objectId: initial.id,
    changes: { atoms: initial.atoms.map((atom, index) => ({ ...atom, ...points[index]! })) }
  }));
}
const ethane = (at: Point = { x: 300, y: 300 }) => drawn(createPhase4Document("Hidden atoms"), "CC", [at, { x: at.x + L, y: at.y }]);
const upright = () => drawn(createPhase4Document("Hidden atoms"), "CC", [{ x: 300, y: 300 }, { x: 300, y: 300 + L }]);
const deselected = (document: ChemDraftDocument): ChemDraftDocument => ({
  ...document, selection: { ...document.selection, objectIds: [] }
});

/** What lies where it does not belong: an atom on another atom, or on a bond it is not part of. */
function hiddenAtoms(document: ChemDraftDocument): string[] {
  const all = molecules(document).flatMap(molecule => molecule.atoms.map(atom => ({ molecule, atom })));
  const found: string[] = [];
  all.forEach(({ molecule, atom }, index) => {
    for (const other of all.slice(index + 1)) {
      if (Math.hypot(atom.x - other.atom.x, atom.y - other.atom.y) <= hiddenWithin) found.push(`${molecule.id}/${atom.id} on ${other.molecule.id}/${other.atom.id}`);
    }
    for (const owner of molecules(document)) {
      for (const bond of owner.bonds) {
        if (owner === molecule && (bond.fromAtomId === atom.id || bond.toAtomId === atom.id)) continue;
        const [from, to] = [bond.fromAtomId, bond.toAtomId].map(id => owner.atoms.find(candidate => candidate.id === id)!);
        if (distanceToSegment(atom, from, to) <= hiddenWithin) found.push(`${molecule.id}/${atom.id} in ${owner.id}/${bond.id}`);
      }
    }
  });
  return found;
}

describe("no tool leaves an atom hidden", () => {
  let root: Root;
  let container: HTMLDivElement;
  let descriptors: Array<PropertyDescriptor | undefined>;
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0));
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
    descriptors = captureMethods.map(name => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    for (const name of captureMethods) Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true, value: name === "hasPointerCapture" ? () => false : () => {}
    });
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
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, name);
    });
    window.history.replaceState(null, "", "/");
    delete window.__CHEMDRAFT_AGENT__;
  });

  const current = () => window.__CHEMDRAFT_AGENT__!.snapshot().document;
  const command = (id: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
  const undoable = () => container.querySelector('[data-can-undo="true"]') !== null;
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";

  async function mount(tool: string, initialDocument: ChemDraftDocument, key: string) {
    await act(async () => root.render(createElement(MainWindow, {
      key,
      initialDocument,
      initialActiveToolCommandId: tool,
      initialCrosshairsVisible: false,
      initialRulersVisible: false,
      initialPaletteMode: "hidden",
      nativePalette: true
    })));
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) {
      element.getBoundingClientRect = () => rect;
    }
  }

  async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point, target: Element) {
    await act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: point.x, clientY: point.y
      });
      Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPointer: { value: true }, isPrimary: { value: true } });
      target.dispatchEvent(event);
    });
  }

  /**
   * One gesture on a fresh mount: a click, or a press, the points it passes and its release (at the last one).
   * `on`: the object the press is on, by its index in the document, else the page. Then the app's own undo.
   */
  async function gesture(tool: string, initial: ChemDraftDocument, press: Point, path: Point[], key: string, on?: number) {
    await mount(tool, initial, key);
    const before = molecules(current());
    const target = on === undefined ? container.querySelector(".page")! : container.querySelector(`[data-object-id="${before[on]!.id}"]`)!;
    await pointer("pointerdown", press, target);
    for (const point of path.slice(0, -1)) await pointer("pointermove", point, target);
    if (path.length > 0) await pointer("pointermove", path.at(-1)!, target);
    const shown = current();
    const shownStatus = status();
    await pointer("pointerup", path.at(-1) ?? press, target);
    const after = current();
    const result = { before, shown, after, changed: undoable(), shownStatus, status: status() };
    await command("edit.undo");
    if (result.changed) expect(molecules(current()), key).toEqual(before);
    await command("edit.redo");
    if (result.changed) expect(molecules(current()), key).toEqual(molecules(after));
    return result;
  }

  const line = (from: Point, to: Point, count = 6): Point[] =>
    Array.from({ length: count }, (_, index) => ({ x: from.x + (to.x - from.x) * (index + 1) / count, y: from.y + (to.y - from.y) * (index + 1) / count }));

  describe("a bond clicked on empty page", () => {
    // The click is the middle of the new bond, which rises 30 degrees from its left end to its right.
    // The ethane stands upright, so that the click is on empty page and not on its bond.
    const half = { x: L / 2 * Math.cos(Math.PI / 6), y: L / 2 * Math.sin(Math.PI / 6) };

    it.each([
      ["its left end", { x: 300 + half.x, y: 300 - half.y }],
      ["its right end", { x: 300 - half.x, y: 300 + L + half.y }],
      ["its left end, a pixel off", { x: 300 + half.x + 1, y: 300 - half.y - 1.5 }]
    ])("%s on an atom, 11 px from the click's atom, turns to a free direction", async (name, click) => {
      for (const tool of ["tool.bond", "tool.doubleBond"]) for (const selected of [true, false]) {
        const start = selected ? upright() : deselected(upright());
        const key = `${tool}-${name}-${selected}`;
        const { after, changed } = await gesture(tool, start, click, [], key);
        expect(changed, key).toBe(true);
        expect(molecules(after), key).toHaveLength(2);
        expect(hiddenAtoms(after), key).toEqual([]);
        expect(after.selection.objectIds, key).toEqual([molecules(after)[1]!.id]);
        // The bond keeps its length and is centered where the click was.
        const [added] = molecules(after).slice(1);
        const [first, second] = added!.atoms;
        expect(Math.hypot(first!.x - second!.x, first!.y - second!.y), key).toBeCloseTo(L, 6);
        expect((first!.x + second!.x) / 2, key).toBeCloseTo(click.x, 6);
        expect((first!.y + second!.y) / 2, key).toBeCloseTo(click.y, 6);
      }
    });

    it("on free paper it is the bond it always was", async () => {
      const { after } = await gesture("tool.bond", upright(), { x: 500, y: 400 }, [], "bond-free");
      const [first, second] = molecules(after)[1]!.atoms;
      expect(first).toMatchObject({ x: 500 - half.x, y: 400 + half.y });
      expect(second).toMatchObject({ x: 500 + half.x, y: 400 - half.y });
    });
  });

  describe.each([["tool.chain", "chain"], ["tool.chainFlexible", "flexible chain"]])("the %s", (tool, name) => {
    // Six bonds along y = 300: the 7th atom of the chain is on the axis, at the atom of the other molecule.
    const target = { x: 300, y: 300 };
    const press = { x: target.x - 6 * step, y: 300 };
    const joinedAtoms = 2 + 6;

    it.each([0, 2, -2])(`a ${name} that ends %s px from another molecule's atom joins it, in the preview too`, async off => {
      const start = { x: press.x + off, y: 300 };
      const { shown, after, changed } = await gesture(tool, ethane(), start, line(start, target), `${tool}-join-${off}`);
      expect(changed).toBe(true);
      for (const document of [shown, after]) {
        expect(molecules(document)).toHaveLength(1);
        expect(molecules(document)[0]!.atoms).toHaveLength(joinedAtoms);
        expect(molecules(document)[0]!.bonds).toHaveLength(joinedAtoms - 1);
        expect(hiddenAtoms(document)).toEqual([]);
        expect(document.selection.objectIds).toEqual([molecules(document)[0]!.id]);
      }
      expect(positions(shown)).toEqual(positions(after));
      // The two ends of the ethane are two of the atoms, both bonded to what they were: the join is a bond to the target atom.
      const joined = molecules(after)[0]!;
      const targetAtom = joined.atoms.find(atom => atom.x === target.x && atom.y === target.y)!;
      expect(joined.bonds.filter(bond => bond.fromAtomId === targetAtom.id || bond.toAtomId === targetAtom.id)).toHaveLength(2);
      expect(joined.chemistry?.formula).toBe("C8H18");
    });

    it(`a ${name} from an atom of one molecule to an atom of another merges the two`, async () => {
      // Four bonds from the first ethane's right atom to the left atom of the second.
      const first = { x: 200, y: 300 };
      const second = { x: first.x + L + 4 * step, y: 300 };
      const document = drawn(ethane(first), "CC", [second, { x: second.x + L, y: 300 }]);
      const { shown, after, changed } = await gesture(tool, document, { x: first.x + L, y: 300 }, line({ x: first.x + L, y: 300 }, second), `${tool}-merge`, 0);
      expect(changed).toBe(true);
      for (const result of [shown, after]) {
        expect(molecules(result)).toHaveLength(1);
        expect(molecules(result)[0]!.atoms).toHaveLength(7);
        expect(hiddenAtoms(result)).toEqual([]);
        expect(result.selection.objectIds).toEqual([molecules(result)[0]!.id]);
      }
      expect(positions(shown)).toEqual(positions(after));
      expect(molecules(after)[0]!.chemistry?.formula).toBe("C7H16");
    });

    it(`the middle atoms of a ${name} that crosses another molecule stay unjoined, and none lies on it`, async () => {
      const ends = { x: press.x + 14 * step + 5, y: 300 };
      const { shown, after, changed } = await gesture(tool, ethane(), press, line(press, ends, 14), `${tool}-across`);
      expect(changed).toBe(true);
      for (const document of [shown, after]) {
        expect(molecules(document)).toHaveLength(2);
        expect(hiddenAtoms(document)).toEqual([]);
      }
      expect(positions(shown)).toEqual(positions(after));
    });

    // The bond is 400 px long: neither of its atoms is anywhere near the chain, whose ninth atom lies on it.
    const longBond = () => drawn(createPhase4Document("Hidden atoms"), "CC", [{ x: 100, y: 300 }, { x: 500, y: 300 }]);
    const from = { x: 300, y: 450 };
    const onAtom = (document: ChemDraftDocument) => hiddenAtoms(document).filter(found => found.includes(" on "));

    it(`a ${name} whose last atom would lie in the middle of a long bond leaves that atom out`, async () => {
      const { shown, after, changed } = await gesture(tool, longBond(), from, line(from, { x: from.x, y: from.y - 8 * step }, 8), `${tool}-long`);
      expect(changed).toBe(true);
      for (const document of [shown, after]) {
        expect(molecules(document)).toHaveLength(2);
        expect(molecules(document)[1]!.atoms).toHaveLength(8);
        expect(hiddenAtoms(document)).toEqual([]);
      }
      expect(positions(shown)).toEqual(positions(after));
    });

    // Point of the rule: only the last atom is judged against bonds. (A chain that crosses a bond keeps its zigzag.)
    it(`a ${name} that crosses a long bond in the middle keeps every atom, none on another atom`, async () => {
      const { shown, after, changed } = await gesture(tool, longBond(), from, line(from, { x: from.x, y: from.y - 12 * step }, 12), `${tool}-cross`);
      expect(changed).toBe(true);
      for (const document of [shown, after]) {
        expect(molecules(document)[1]!.atoms).toHaveLength(13);
        expect(onAtom(document)).toEqual([]);
      }
      expect(positions(shown)).toEqual(positions(after));
    });

    it(`a ${name} on free paper is the chain it always was`, async () => {
      const start = { x: 100, y: 500 };
      const { after } = await gesture(tool, ethane(), start, line(start, { x: start.x + 4 * step, y: start.y }, 4), `${tool}-free`);
      const chain = molecules(after)[1]!;
      expect(chain.atoms).toHaveLength(5);
      expect(chain.atoms.map(atom => [atom.x, atom.y])).toEqual([0, 1, 2, 3, 4].map(index => [
        expect.closeTo(start.x + index * step, 6), expect.closeTo(start.y - (index % 2) * L / 2, 6)
      ]));
    });
  });

  describe("a chain pressed where both click directions are taken", () => {
    // The ethane stands where the press's two click directions end; the drag goes the other way.
    const standing = () => drawn(createPhase4Document("Hidden atoms"), "CC", [{ x: 219, y: 289 }, { x: 219, y: 311 }]);
    const press = { x: 200, y: 300 };
    const away = { x: 100, y: 300 };

    it.each(["tool.chain", "tool.chainFlexible"])("%s: still starts the drag, and draws the chain it draws on empty paper", async tool => {
      const bare = await gesture(tool, createPhase4Document("Hidden atoms"), press, line(press, away), `${tool}-bare`);
      const { shown, after, changed } = await gesture(tool, standing(), press, line(press, away), `${tool}-taken`);
      expect(changed).toBe(true);
      for (const document of [shown, after]) {
        expect(molecules(document)).toHaveLength(2);
        expect(molecules(document)[1]!.atoms.map(({ x, y }) => ({ x, y }))).toEqual(molecules(bare.after)[0]!.atoms.map(({ x, y }) => ({ x, y })));
      }
    });
  });

  describe("a flexible chain that comes back round to its first atom", () => {
    // The carbon at the right end of ethane, and a circle through it, once around, that ends on its bond.
    const source = { x: 322, y: 300 };
    const around = (radii: number, count = 120): Point[] => {
      const radius = radii * L;
      const centre = { x: source.x + radius, y: source.y };
      return Array.from({ length: count + 1 }, (_, index) => polar(centre, 180 + 360 * index / count, radius)).slice(1);
    };

    it.each([1.5, 1.8])("at %s bond lengths draws no atom on the ethane's bond", async radii => {
      const { shown, after, changed } = await gesture("tool.chainFlexible", ethane(), source, around(radii), `circle-${radii}`, 0);
      expect(changed).toBe(true);
      for (const document of [shown, after]) {
        expect(hiddenAtoms(document)).toEqual([]);
        // Every carbon in the formula is one the drawing shows.
        const [molecule] = molecules(document);
        expect(molecule!.atoms.length).toBeGreaterThan(2);
      }
      expect(positions(shown)).toEqual(positions(after));
      const carbons = molecules(after)[0]!.atoms.length;
      expect(molecules(after)[0]!.chemistry?.formula).toBe(`C${carbons}H${2 * carbons + 2}`);
    });

    it.each([1.4, 1.6])("at %s bond lengths the end is clear of the bond, as it was (guard)", async radii => {
      const { after } = await gesture("tool.chainFlexible", ethane(), source, around(radii), `circle-${radii}`, 0);
      const [bondFrom, bondTo] = [{ x: 300, y: 300 }, source];
      const [molecule] = molecules(after);
      expect(distanceToSegment(molecule!.atoms.at(-1)!, bondFrom, bondTo)).toBeGreaterThan(hiddenWithin);
      // The atoms that the circle first drew are all still there.
      expect(molecule!.atoms.length).toBeGreaterThanOrEqual(radii === 1.4 ? 11 : 13);
    });
  });

  describe("where no direction is free", () => {
    const noBond = "No free space for a bond here. Drag to choose a direction.";
    const noChain = "No free space for a chain here. Drag to choose a direction.";
    // The ethane stands where both click directions of the press end.
    const standing = () => drawn(createPhase4Document("Hidden atoms"), "CC", [{ x: 219, y: 289 }, { x: 219, y: 311 }]);
    const press = { x: 200, y: 300 };
    // Atoms every 15 degrees on a circle of half a bond length round (300, 300): each direction of a bond clicked there ends on one.
    const surrounded = () => drawn(createPhase4Document("Hidden atoms"), `C${"C".repeat(23)}`,
      Array.from({ length: 24 }, (_, index) => polar({ x: 300, y: 300 }, index * 15, L / 2)));
    const clicked = { x: 300, y: 300 };

    it.each([
      ["tool.chain", standing(), press, noChain],
      ["tool.chainFlexible", standing(), press, noChain],
      ["tool.bond", surrounded(), clicked, noBond],
      ["tool.doubleBond", surrounded(), clicked, noBond]
    ])("%s: a click draws nothing, leaves no undo entry and says so", async (tool, start, at, message) => {
      const { before, after, changed, status } = await gesture(tool, start, at, [], `${tool}-click-taken`);
      expect(changed).toBe(false);
      expect(molecules(after)).toEqual(before);
      expect(status).toBe(message);
    });

    it.each([
      ["tool.chain", standing(), press, { x: 100, y: 300 }],
      ["tool.chainFlexible", standing(), press, { x: 100, y: 300 }],
      ["tool.bond", surrounded(), clicked, { x: 360, y: 300 }]
    ])("%s: the drag from that press still starts, and draws on the free side", async (tool, start, at, away) => {
      const { shown, after, changed } = await gesture(tool, start, at, line(at, away), `${tool}-drag-free`);
      expect(changed).toBe(true);
      for (const document of [shown, after]) {
        expect(molecules(document)).toHaveLength(2);
        expect(molecules(document)[1]!.atoms.length).toBeGreaterThanOrEqual(2);
        // (The atoms standing round the press lie on each other; the new ones lie on none.)
        expect(hiddenAtoms(document).filter(found => found.startsWith(molecules(document)[1]!.id) || found.includes(` on ${molecules(document)[1]!.id}/`))).toEqual([]);
      }
      expect(positions(shown)).toEqual(positions(after));
    });

    it.each(["tool.chain", "tool.chainFlexible"])("%s: a drag that would lie on an atom on both sides draws nothing and says so", async tool => {
      const toward = { x: 300, y: 300 };
      const { before, shown, after, changed, shownStatus, status } = await gesture(tool, standing(), press, line(press, toward), `${tool}-drag-taken`);
      expect(changed).toBe(false);
      expect(molecules(shown)).toEqual(before);
      expect(molecules(after)).toEqual(before);
      expect([shownStatus, status]).toEqual([noChain, "No free space for a chain there."]);
    });

    it.each(["tool.chain", "tool.chainFlexible"])("%s: a chain that stops before an atom says so, in the preview and on release", async tool => {
      // The third atom of a chain along y = 300 lies on the ethane's first atom, from either side.
      const ethaneAt = { x: press.x + 2 * step, y: 300 };
      const start = ethane(ethaneAt);
      const { shown, after, changed, shownStatus, status } = await gesture(tool, start, press, line(press, { x: 300, y: 300 }, 12), `${tool}-stops`);
      expect(changed).toBe(true);
      for (const document of [shown, after]) {
        expect(molecules(document)[1]!.atoms).toHaveLength(2);
        expect(hiddenAtoms(document)).toEqual([]);
      }
      expect([shownStatus, status]).toEqual(["The chain stops before an atom it would lie on.", "The chain stops before an atom it would lie on."]);
    });

    it.each(["tool.chain", "tool.chainFlexible"])("%s: a chain whose last atom lies on a bond leaves it out and says so", async tool => {
      const longBond = drawn(createPhase4Document("Hidden atoms"), "CC", [{ x: 100, y: 300 }, { x: 500, y: 300 }]);
      const from = { x: 300, y: 450 };
      const { shown, after, shownStatus, status } = await gesture(tool, longBond, from, line(from, { x: from.x, y: from.y - 8 * step }, 8), `${tool}-bond-end`);
      expect(molecules(shown)[1]!.atoms).toHaveLength(8);
      expect(molecules(after)[1]!.atoms).toHaveLength(8);
      expect([shownStatus, status]).toEqual(["The chain's last atom would lie on a bond, so it is left out.", "The chain's last atom would lie on a bond, so it is left out."]);
    });
  });

  describe("what the status line says after a drag", () => {
    const press = { x: 200, y: 300 };
    const escape = () => act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });

    it.each(["tool.chain", "tool.chainFlexible"])("%s: a drag canceled with the note of a shortened chain shown takes the note off the status line", async tool => {
      await mount(tool, ethane({ x: press.x + 2 * step, y: 300 }), `${tool}-cancel`);
      const target = container.querySelector(".page")!;
      await pointer("pointerdown", press, target);
      for (const point of line(press, { x: 300, y: 300 }, 12)) await pointer("pointermove", point, target);
      expect(status()).toBe("The chain stops before an atom it would lie on.");
      // The pointer's capture is lost: the drag ends as Escape ends it, with no word of its own.
      await act(async () => {
        const event = new Event("lostpointercapture", { bubbles: true });
        Object.defineProperty(event, "pointerId", { value: 7 });
        target.dispatchEvent(event);
      });
      expect(molecules(current())).toHaveLength(1);
      expect(status()).not.toMatch(/stops before an atom/);
    });

    it.each(["tool.chain", "tool.chainFlexible"])("%s: Escape on a chain drawn shorter takes the note off the status line", async tool => {
      await mount(tool, ethane({ x: press.x + 2 * step, y: 300 }), `${tool}-escape`);
      const target = container.querySelector(".page")!;
      await pointer("pointerdown", press, target);
      for (const point of line(press, { x: 300, y: 300 }, 12)) await pointer("pointermove", point, target);
      expect(status()).toBe("The chain stops before an atom it would lie on.");
      await escape();
      expect(status()).not.toMatch(/stops before an atom/);
      await pointer("pointerup", { x: 300, y: 300 }, target);
      expect(molecules(current())).toHaveLength(1);
      expect(status()).not.toMatch(/stops before an atom/);
    });
  });

  describe("the growth arrow of the bond tool", () => {
    const arrows = () => [...container.querySelectorAll(".native-bond-preview-option-selected line")].map(arrow => {
      const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map(name => Number(arrow.getAttribute(name)));
      const length = Math.hypot(x2! - x1!, y2! - y1!);
      return { x: (x2! - x1!) / length, y: (y2! - y1!) / length };
    });

    async function hoverArrow(start: ChemDraftDocument, key: string) {
      await mount("tool.bond", start, key);
      const [first] = molecules(current());
      const source = first!.atoms[1]!;
      await pointer("pointermove", source, container.querySelector(".page")!);
      return { first: first!, source, shown: arrows() };
    }

    it("points where the click draws, beside another molecule", async () => {
      const alone = await hoverArrow(deselected(ethane()), "arrow-alone");
      expect(alone.shown).toHaveLength(1);
      const free = alone.shown[0]!;
      // Another molecule's atom where that bond would end.
      const beside = deselected(drawn(ethane(), "C", [{ x: alone.source.x + free.x * L, y: alone.source.y + free.y * L }]));
      const { first, source, shown } = await hoverArrow(beside, "arrow-beside");
      expect(shown).toHaveLength(1);
      expect(Math.hypot(shown[0]!.x - free.x, shown[0]!.y - free.y)).toBeGreaterThan(0.1);
      const wrapper = container.querySelector(`[data-object-id="${first.id}"]`)!;
      await pointer("pointerdown", source, wrapper);
      await pointer("pointerup", source, wrapper);
      const grown = molecules(current()).find(molecule => molecule.id === first.id)!;
      expect(grown.atoms).toHaveLength(3);
      const added = grown.atoms[2]!;
      expect(added.x - source.x).toBeCloseTo(shown[0]!.x * L, 4);
      expect(added.y - source.y).toBeCloseTo(shown[0]!.y * L, 4);
      expect(hiddenAtoms(current())).toEqual([]);
    });
  });
});
