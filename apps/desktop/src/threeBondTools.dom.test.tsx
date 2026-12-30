// @vitest-environment jsdom

// The Dashed, Dative and Hydrogen Bond tools through real pointer events and the real command path: every
// tool on every kind of bond by a click and by a drag from either end, each with Undo and Redo, the keys
// over a bond and an atom, and what the canvas shows before the release. The same tools as plain
// functions, with the keys, flyouts and search, are in threeBondTools.test.ts.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject, Point } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import { nativeHydrogenBondNeedsAtomsSentence, normalizeCommittedDocument } from "./documentWorkflow";
import {
  atom, bond, described, kindBond, molecule, molecules, nitrogenPlatinum, pageOf, toolTable, type Kind
} from "./testSupport/threeBondFixtures";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }

const toolIds = { "dashed-single": "tool.dashedBond", dative: "tool.dativeBond", hydrogen: "tool.hydrogenBond" } as const;
const refusalFor = { "dashed-single": "A dashed single bond can only be drawn on a single bond", dative: "A dative bond can only be drawn on a single bond" } as const;
const dashedSingleStatus = "Dashed single bond: counts as a real bond. For a metal use Dative Bond.";

describe("the three bond tools, through the pointer", () => {
  let root: Root;
  let container: HTMLDivElement;
  let descriptors: Array<PropertyDescriptor | undefined>;
  const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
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
  const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
  const command = (id: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
  const undoable = () => container.querySelector('[data-can-undo="true"]') !== null;
  const nowMolecules = () => molecules(current());

  async function mount(tool: string, initialDocument: ChemDraftDocument, key: string) {
    await act(async () => root.render(createElement(MainWindow, {
      key, initialDocument, initialActiveToolCommandId: tool, initialCrosshairsVisible: false, initialRulersVisible: false,
      initialPaletteMode: "hidden", nativePalette: true
    })));
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
    for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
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
  const wrapperOf = (object: MoleculeObject) => container.querySelector<HTMLElement>(`[data-object-id="${object.id}"]`)!;
  const page = () => container.querySelector<HTMLElement>(".page")!;

  async function press(key: string, shiftKey = false) {
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", {
        key, code: /^\d$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`, bubbles: true, cancelable: true, shiftKey
      }));
    });
  }

  /** One gesture on a fresh mount, with the app's own Undo and Redo after it: one gesture is one history entry. */
  async function run(tool: string, initialDocument: ChemDraftDocument, gesture: { click: Point } | { from: Point; to: Point }, key: string) {
    await mount(tool, initialDocument, key);
    const before = nowMolecules();
    const wrapper = wrapperOf(before[0]!);
    let shown: { style?: string | null; head: boolean; line?: { x1: number; y1: number; x2: number; y2: number }; headTip?: Point } | undefined;
    if ("click" in gesture) {
      await pointer("pointerdown", gesture.click, wrapper);
      await pointer("pointerup", gesture.click, wrapper);
    } else {
      await pointer("pointerdown", gesture.from, wrapper);
      await pointer("pointermove", gesture.to, wrapper);
      shown = shownPreview();
      await pointer("pointerup", gesture.to, wrapper);
    }
    const after = nowMolecules();
    const statusText = status();
    const wasUndoable = undoable();
    await command("edit.undo");
    const undone = nowMolecules();
    const stillUndoable = undoable();
    await command("edit.redo");
    const redone = nowMolecules();
    if (wasUndoable) {
      expect(undone, key).toEqual(before);
      expect(stillUndoable, key).toBe(false);
      expect(redone, key).toEqual(after);
    }
    return { before, after, statusText, undoable: wasUndoable, shown };
  }

  /** The rubber band the canvas draws mid-drag: its kind, and where a dative head is (the tip, against the band's ends). */
  function shownPreview() {
    const band = container.querySelector(".native-freeform-bond-preview");
    const line = band?.querySelector(".native-bond-freeform-line");
    const polygon = band?.querySelector(".native-freeform-dative-head");
    const first = polygon?.getAttribute("points")?.split(" ")[0]?.split(",").map(Number);
    return {
      style: band?.getAttribute("data-freeform-bond-style"),
      head: polygon !== null && polygon !== undefined,
      line: line ? {
        x1: Number(line.getAttribute("x1")), y1: Number(line.getAttribute("y1")),
        x2: Number(line.getAttribute("x2")), y2: Number(line.getAttribute("y2"))
      } : undefined,
      headTip: first ? { x: first[0]!, y: first[1]! } : undefined,
      dasharray: (line as SVGElement | null | undefined)?.style.strokeDasharray
    };
  }

  const kinds = Object.keys(kindBond) as Kind[];
  const tools = Object.keys(toolTable) as Array<keyof typeof toolTable>;
  const doc = (kind: Kind) => normalizeCommittedDocument(nitrogenPlatinum(kind).document);
  const midpoint = (object: MoleculeObject): Point => ({
    x: (object.atoms[0]!.x + object.atoms[1]!.x) / 2, y: (object.atoms[0]!.y + object.atoms[1]!.y) / 2
  });
  const bondOf = (object: MoleculeObject) => object.bonds[0]!;
  const describeMolecule = (object: MoleculeObject) => [
    bondOf(object).order, bondOf(object).display?.bondStyle, bondOf(object).display?.dativeArrow ? "arrow" : undefined,
    `${bondOf(object).fromAtomId}>${bondOf(object).toAtomId}`
  ].filter(Boolean).join(" ");

  it.each(tools.flatMap(tool => kinds.map(kind => [tool, kind] as const)))(
    "%s on a %s bond: a click, and a drag from either end, each one undo entry",
    async (tool, kind) => {
      const document = doc(kind);
      const [start] = molecules(document);
      const [n, pt] = start!.atoms;
      const before = describeMolecule(start!);
      const expected = toolTable[tool][kind];
      const gestures = [
        ["click", { click: midpoint(start!) }],
        ["fromN", { from: { x: n!.x, y: n!.y }, to: { x: pt!.x, y: pt!.y } }],
        ["fromPt", { from: { x: pt!.x, y: pt!.y }, to: { x: n!.x, y: n!.y } }]
      ] as const;
      for (const [name, gesture] of gestures) {
        const result = await run(toolIds[tool], document, gesture, `${tool}-${kind}-${name}`);
        const want = expected[name] === "unchanged" ? before : expected[name];
        expect(describeMolecule(result.after[0]!), `${tool} on ${kind}, ${name}`).toBe(want);
        expect(result.undoable, `${tool} on ${kind}, ${name}`).toBe(expected[name] !== "unchanged");
        expect(result.after[0]!.bonds, name).toHaveLength(1);
        expect(result.after[0]!.atoms, name).toHaveLength(2);
        if (expected[name] === "unchanged") {
          expect(result.after, name).toEqual(result.before);
          // A refusal names the kind; a bond already as asked for says so.
          expect(result.statusText, name).toBe(kind === "double" && tool !== "hydrogen" ? refusalFor[tool as "dashed-single" | "dative"]
            : tool === "dative" ? "dative bond already points that way" : `${tool === "hydrogen" ? "hydrogen" : "dashed single"} bond already applied`);
        }
      }
    },
    30_000
  );

  it("the status of each tool on a plain bond names the kind", async () => {
    const document = doc("plain");
    const midway = midpoint(molecules(document)[0]!);
    expect((await run("tool.dashedBond", document, { click: midway }, "status-dashed")).statusText).toBe(dashedSingleStatus);
    expect((await run("tool.dativeBond", document, { click: midway }, "status-dative")).statusText)
      .toBe("Set bond to a dative bond: an arrow from N to Pt; no covalent valence on either atom");
    expect((await run("tool.hydrogenBond", document, { click: midway }, "status-hydrogen")).statusText)
      .toBe("Set bond to a hydrogen bond: it joins the two atoms but is not a chemical bond. The formula changed from H2NPt to H3NPt because a hydrogen bond is not a chemical bond.");
  }, 30_000);

  describe("a new bond between two atoms of two molecules", () => {
    const pair = (a: [string, string], b: [string, string]) => normalizeCommittedDocument(pageOf([
      molecule("m1", [atom(a[0], a[1], 300, 300)], []), molecule("m2", [atom(b[0], b[1], 322, 300)], [])
    ], "m1"));

    async function drag(tool: string, document: ChemDraftDocument, from: 0 | 1, key: string) {
      await mount(tool, document, key);
      const [first, second] = nowMolecules();
      const source = (from === 0 ? first : second)!, target = (from === 0 ? second : first)!;
      const wrapper = wrapperOf(source);
      await pointer("pointerdown", source.atoms[0]!, wrapper);
      await pointer("pointermove", target.atoms[0]!, wrapper);
      const shown = shownPreview();
      await pointer("pointerup", target.atoms[0]!, wrapper);
      return { shown, after: nowMolecules(), statusText: status(), wasUndoable: undoable() };
    }

    it("N to Pt drawn in each direction is one drawing object with an arrow that points at the Pt; Undo and Redo restore it", async () => {
      for (const from of [0, 1] as const) {
        const document = pair(["n", "N"], ["pt", "Pt"]);
        const { after, shown, wasUndoable } = await drag("tool.dativeBond", document, from, `n-pt-${from}`);
        expect(after, `from ${from}`).toHaveLength(1);
        const [joined] = after;
        const toPt = joined!.atoms.find(candidate => candidate.element === "Pt")!;
        expect(bondOf(joined!).toAtomId, `from ${from}`).toBe(toPt.id);
        expect(bondOf(joined!).display).toEqual({ bondStyle: "dashed", dativeArrow: true });
        expect(joined!.chemistry?.formula).toBe("H3NPt");
        expect(wasUndoable).toBe(true);
        // The rubber band drew the arrow, with its head at the Pt end of the band.
        expect(shown.style).toBe("dative");
        expect(shown.head).toBe(true);
        const end = from === 0 ? { x: shown.line!.x2, y: shown.line!.y2 } : { x: shown.line!.x1, y: shown.line!.y1 };
        expect(shown.headTip).toEqual(end);
        await command("edit.undo");
        expect(nowMolecules(), `from ${from}`).toHaveLength(2);
        expect(undoable()).toBe(false);
        await command("edit.redo");
        expect(nowMolecules(), `from ${from}`).toEqual(after);
      }
    }, 30_000);

    it("N to B points from the first atom to the second, and a second click reverses it, once, with its own undo entry", async () => {
      const document = pair(["n", "N"], ["b", "B"]);
      const { after } = await drag("tool.dativeBond", document, 0, "n-b");
      const [joined] = after;
      const element = (id: string) => joined!.atoms.find(candidate => candidate.id === id)!.element;
      expect(`${element(bondOf(joined!).fromAtomId)}>${element(bondOf(joined!).toAtomId)}`).toBe("N>B");
      // The bond is drawn; now the tool's click on it turns it round.
      const wrapper = wrapperOf(joined!);
      await pointer("pointerdown", midpoint(joined!), wrapper);
      await pointer("pointerup", midpoint(joined!), wrapper);
      const [reversed] = nowMolecules();
      expect(`${element(bondOf(reversed!).fromAtomId)}>${element(bondOf(reversed!).toAtomId)}`).toBe("B>N");
      expect(status()).toBe("Reversed dative bond: donor and acceptor changed places (now B to N)");
      await command("edit.undo");
      expect(status()).toBe("Undid Reverse dative bond");
      expect(`${element(bondOf(nowMolecules()[0]!).fromAtomId)}>${element(bondOf(nowMolecules()[0]!).toAtomId)}`).toBe("N>B");
      await command("edit.undo");
      expect(nowMolecules()).toHaveLength(2);
      await command("edit.redo");
      await command("edit.redo");
      expect(nowMolecules()[0]).toEqual(reversed);
    }, 30_000);

    /** The middle of the visible line of the two waters' hydrogen bond, which shows from x 306.25 to 310.34. */
    const waterDash = { x: 308.3, y: 300 };

    it.each([
      ["the middle of the hydrogen bond's line", waterDash.x, "bond"],
      // Within the left O's 8 px circle, but on the line and off every letter.
      ["the line's end inside the left O's circle", 306.75, "bond"],
      // The atoms' midpoint is under the right water's O.
      ["a letter of the right water", 311, "atom"]
    ] as const)("two waters: on %s the eraser takes the %s", async (_where, x, taken) => {
      const document = pair(["o1", "O"], ["o2", "O"]);
      const { after } = await drag("tool.hydrogenBond", document, 0, `waters-at-${x}`);
      const [joined] = after;
      await command("tool.eraser");
      await pointer("pointerdown", { x, y: 300 }, wrapperOf(joined!));
      await pointer("pointerup", { x, y: 300 }, wrapperOf(joined!));
      expect(status()).toBe(taken === "bond" ? "Deleted hydrogen bond" : "Erased atom");
      expect(nowMolecules().flatMap(candidate => candidate.atoms)).toHaveLength(taken === "bond" ? 2 : 1);
    }, 30_000);

    it("two waters joined by a hydrogen bond are one drawing object; the eraser leaves both O atoms with their hydrogens", async () => {
      const document = pair(["o1", "O"], ["o2", "O"]);
      const { after, shown, wasUndoable } = await drag("tool.hydrogenBond", document, 0, "waters");
      expect(wasUndoable).toBe(true);
      expect(shown.style).toBe("hydrogen");
      expect(shown.dasharray).not.toBe("");
      expect(shown.head).toBe(false);
      const [joined] = after;
      expect(after).toHaveLength(1);
      expect(bondOf(joined!).order).toBe("hydrogen");
      expect([joined!.structure, joined!.chemistry?.formula]).toEqual(["O.O", "H4O2"]);
      expect(status()).toBe("Hydrogen bond drawn: it joins the two atoms but is not a chemical bond");

      await command("tool.eraser");
      // The atoms' midpoint is on the right water's O, and label letters now erase their atom: press the bond's own line.
      await pointer("pointerdown", waterDash, wrapperOf(joined!));
      await pointer("pointerup", waterDash, wrapperOf(joined!));
      const [erased] = nowMolecules();
      expect(status()).toBe("Deleted hydrogen bond");
      expect(erased!.atoms.map(candidate => candidate.element)).toEqual(["O", "O"]);
      expect(erased!.bonds).toEqual([]);
      expect([erased!.structure, erased!.chemistry?.formula]).toEqual(["O.O", "H4O2"]);
      await command("edit.undo");
      expect(bondOf(nowMolecules()[0]!).order).toBe("hydrogen");
      await command("edit.redo");
      expect(nowMolecules()[0]!.bonds).toEqual([]);
    }, 30_000);
  });

  describe("the hydrogen bond tool where there is no second atom", () => {
    const carbon = () => normalizeCommittedDocument(pageOf([molecule("m", [atom("a", "O", 300, 300), atom("b", "C", 322, 300)], [bond("x", "a", "b")])]));

    it("a drag from an atom into empty space draws nothing, shows no band, and says why", async () => {
      const document = carbon();
      await mount("tool.hydrogenBond", document, "empty-drag");
      const before = nowMolecules();
      const wrapper = wrapperOf(before[0]!);
      await pointer("pointerdown", before[0]!.atoms[0]!, wrapper);
      await pointer("pointermove", { x: 290, y: 340 }, wrapper);
      expect(container.querySelector(".native-freeform-bond-preview")).toBeNull();
      await pointer("pointerup", { x: 290, y: 340 }, wrapper);
      expect(status()).toBe(nativeHydrogenBondNeedsAtomsSentence);
      expect(nowMolecules()).toEqual(before);
      expect(undoable()).toBe(false);
    });

    it("a click on an atom, and a click on the empty page, draw nothing and say why", async () => {
      const document = carbon();
      await mount("tool.hydrogenBond", document, "empty-click");
      const before = nowMolecules();
      await pointer("pointerdown", before[0]!.atoms[0]!, wrapperOf(before[0]!));
      await pointer("pointerup", before[0]!.atoms[0]!, wrapperOf(before[0]!));
      expect(status()).toBe(nativeHydrogenBondNeedsAtomsSentence);
      expect(nowMolecules()).toEqual(before);
      await pointer("pointerdown", { x: 600, y: 500 }, page());
      await pointer("pointerup", { x: 600, y: 500 }, page());
      expect(status()).toBe(nativeHydrogenBondNeedsAtomsSentence);
      expect(nowMolecules()).toEqual(before);
      expect(undoable()).toBe(false);
    });

    it("an empty page and the Dative and Dashed tools: a click draws the first bond, an arrow or dashes", async () => {
      for (const [tool, check] of [
        ["tool.dativeBond", (bondOfNew: MoleculeObject["bonds"][number]) => expect(bondOfNew.display).toEqual({ bondStyle: "dashed", dativeArrow: true })],
        ["tool.dashedBond", (bondOfNew: MoleculeObject["bonds"][number]) => expect(bondOfNew.display).toEqual({ bondStyle: "dashed-single" })]
      ] as const) {
        await mount(tool, normalizeCommittedDocument(pageOf([molecule("m", [atom("a", "C", 100, 100)], [])])), `page-${tool}`);
        await pointer("pointerdown", { x: 500, y: 400 }, page());
        // While it is held, the document already holds the bond in its style.
        const held = nowMolecules().find(object => object.id !== "m");
        check(bondOf(held!));
        await pointer("pointerup", { x: 500, y: 400 }, page());
        const added = nowMolecules().find(object => object.id !== "m")!;
        check(bondOf(added));
        expect(status()).toBe(tool === "tool.dativeBond" ? "Dative bond drawn: an arrow from C to C"
          : "Dashed single bond: counts as a real bond. For a metal use Dative Bond.");
      }
      await mount("tool.bond", normalizeCommittedDocument(pageOf([molecule("m", [atom("a", "C", 100, 100)], [])])), "page-bond");
      await pointer("pointerdown", { x: 500, y: 400 }, page());
      await pointer("pointerup", { x: 500, y: 400 }, page());
      expect(status()).toBe("Inserted single bond molecule");
    });
  });

  describe("the rubber band of a drag along a bond shows what the release makes", () => {
    it.each([
      ["tool.dashedBond", "dashed-single"], ["tool.hydrogenBond", "hydrogen"], ["tool.dativeBond", "dative"]
    ] as const)("%s: the band is %s, and the release agrees", async (tool, style) => {
      const document = doc("plain");
      const [start] = molecules(document);
      const [n, pt] = start!.atoms;
      const result = await run(tool, document, { from: { x: n!.x, y: n!.y }, to: { x: pt!.x, y: pt!.y } }, `band-${tool}`);
      expect(result.shown!.style).toBe(style);
      expect(result.shown!.head).toBe(style === "dative");
      if (style === "dative") {
        // N to Pt: the head is at the end of the band, where the Pt is, and the release's arrow ends there.
        expect(result.shown!.headTip).toEqual({ x: result.shown!.line!.x2, y: result.shown!.line!.y2 });
        expect(describeMolecule(result.after[0]!)).toBe("single dashed arrow n>pt");
      }
      if (style === "hydrogen") expect(describeMolecule(result.after[0]!)).toBe("hydrogen n>pt");
    }, 30_000);

    it("a dative drag along a bond between two carbons points where the drag goes; from the other end, the other way", async () => {
      const carbons = () => normalizeCommittedDocument(pageOf([molecule("m", [atom("a", "C", 300, 300), atom("b", "C", 322, 300)], [bond("x", "a", "b")])]));
      for (const [from, to, arrow] of [["a", "b", "a>b"], ["b", "a", "b>a"]] as const) {
        const [start] = molecules(carbons());
        const source = start!.atoms.find(candidate => candidate.id === from)!, target = start!.atoms.find(candidate => candidate.id === to)!;
        const result = await run("tool.dativeBond", carbons(), { from: { x: source.x, y: source.y }, to: { x: target.x, y: target.y } }, `cc-${from}`);
        expect(describeMolecule(result.after[0]!)).toBe(`single dashed arrow ${arrow}`);
        // The head is at the far end of the band, where the arrow points.
        expect(result.shown!.headTip).toEqual({ x: result.shown!.line!.x2, y: result.shown!.line!.y2 });
      }
    }, 30_000);
  });

  describe("the keys d, D, 1, 2 and 3 over a bond, and over an atom", () => {
    const hover = async (point: Point) => {
      await pointer("pointermove", point, page());
      return window.__CHEMDRAFT_AGENT__!.snapshot().hoveredNativeTarget;
    };

    it("d makes the dashed single bond and D the arrow, D again turns it round, and 1 makes it plain; each is one Undo", async () => {
      await mount("tool.select", doc("plain"), "keys-bond");
      const [start] = nowMolecules();
      expect(await hover(midpoint(start!))).toMatchObject({ kind: "bond" });
      await press("d");
      expect(describeMolecule(nowMolecules()[0]!)).toBe("single dashed-single n>pt");
      expect(status()).toBe(dashedSingleStatus);
      await press("D", true);
      expect(describeMolecule(nowMolecules()[0]!)).toBe("single dashed arrow n>pt");
      await press("D", true);
      expect(describeMolecule(nowMolecules()[0]!)).toBe("single dashed arrow pt>n");
      expect(status()).toContain("Reversed dative bond: donor and acceptor changed places (now Pt to N)");
      await press("1");
      expect(describeMolecule(nowMolecules()[0]!)).toBe("single pt>n");
      await press("2");
      expect(bondOf(nowMolecules()[0]!).order).toBe("double");
      await press("3");
      expect(bondOf(nowMolecules()[0]!).order).toBe("triple");
      // d and D on a triple bond are refused with their own sentences, and leave no entry.
      await press("d");
      expect(status()).toBe("A dashed single bond can only be drawn on a single bond");
      await press("D", true);
      expect(status()).toBe("A dative bond can only be drawn on a single bond");
      for (let steps = 0; steps < 7; steps += 1) await command("edit.undo");
      expect(nowMolecules()).toEqual([start]);
      expect(undoable()).toBe(false);
    }, 30_000);

    it("over an atom, d is still the D label and D does nothing", async () => {
      await mount("tool.select", normalizeCommittedDocument(pageOf([molecule("m", [atom("a", "C", 300, 300), atom("b", "C", 322, 300)], [bond("x", "a", "b")])])), "keys-atom");
      const [start] = nowMolecules();
      expect(await hover({ x: 300, y: 300 })).toMatchObject({ kind: "atom", atomId: "a" });
      await press("D", true);
      expect(nowMolecules()).toEqual([start]);
      expect(undoable()).toBe(false);
      await press("d");
      expect(nowMolecules()[0]!.atoms[0]!.element).toBe("D");
      expect(bondOf(nowMolecules()[0]!)).toEqual(bondOf(start!));
    }, 30_000);
  });
});
