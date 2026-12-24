// @vitest-environment jsdom

// The Dashed, Dative and Hydrogen Bond tools on the letters of a label, which count as their atom: a press, a
// let-go, what is shown before the release, and what the status says. As in labelPressTarget.dom.test.tsx, a press
// goes to the element the browser would give it to, and a captured gesture gets its own moves and release.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeBond, MoleculeObject, Point } from "@chemdraft/chem-core";
import { nativeAtomHitRadiusPx, nativeAtomLabelPressBoxes } from "@chemdraft/layout-engine";
import { MainWindow } from "./MainWindow";
import { commitNativeAtomLabelTarget, nativeHydrogenBondNeedsAtomsSentence, normalizeCommittedDocument } from "./documentWorkflow";
import { atom, bond, kindBond, molecule, molecules, pageOf, type Kind } from "./testSupport/threeBondFixtures";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;

let root: Root;
let container: HTMLDivElement;
let captured: Element | undefined;
let descriptors: Array<PropertyDescriptor | undefined>;

beforeEach(() => {
  captured = undefined;
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
  descriptors = captureMethods.map(name => Object.getOwnPropertyDescriptor(Element.prototype, name));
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
  await new Promise(resolve => setImmediate(resolve));
});

const nowMolecules = () => molecules(window.__CHEMDRAFT_AGENT__!.snapshot().document);
const command = (id: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
const undoable = () => container.querySelector('[data-can-undo="true"]') !== null;
const page = () => container.querySelector<HTMLElement>(".page")!;
const gap = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y);
let mounts = 0;

async function mount(tool: string, initialDocument: ChemDraftDocument) {
  captured = undefined;
  await act(async () => root.render(createElement(MainWindow, {
    key: ++mounts, initialDocument, initialActiveToolCommandId: tool, initialCrosshairsVisible: false, initialRulersVisible: false,
    initialPaletteMode: "hidden", nativePalette: true
  })));
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
  for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
}

/** What the browser gives a press at `point`: an atom's circle or a bond's catcher, else the page, for letters too. */
function elementAt(point: Point): Element {
  const catches = (element: Element) => {
    const number = (name: string) => Number(element.getAttribute(name));
    if (element.tagName === "circle") return gap(point, { x: number("cx"), y: number("cy") }) <= number("r");
    if (element.tagName !== "line") return false;
    const from = { x: number("x1"), y: number("y1") }, to = { x: number("x2"), y: number("y2") };
    const along = ((point.x - from.x) * (to.x - from.x) + (point.y - from.y) * (to.y - from.y)) / gap(from, to) ** 2;
    return along >= 0 && along <= 1 && gap(point, { x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along }) <= 10;
  };
  return [...container.querySelectorAll(".native-atom-hit-target, .native-bond-hit-target")].reverse().find(catches) ?? page();
}

async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point) {
  const target = captured ?? elementAt(point);
  await act(async () => {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" || (type === "pointermove" && !captured) ? 0 : 1,
      clientX: point.x, clientY: point.y
    });
    Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPrimary: { value: true } });
    target.dispatchEvent(event);
  });
  return target;
}

type Atom = [element: string, x: number, y: number];
type Edge = [from: number, to: number, extra?: Partial<MoleculeBond>];
/**
 * A page of molecule objects `m0`, `m1`…, their atoms numbered `a0`, `a1`… over the page. An element written with
 * more than its symbol ("AlH3") is typed into the atom's label the way the label editor commits it.
 */
function pageWith(...objects: { atoms: Atom[]; bonds?: Edge[] }[]): ChemDraftDocument {
  let next = 0;
  const typed: { objectId: string; atomId: string; label: string }[] = [];
  const drawn = normalizeCommittedDocument(pageOf(objects.map(({ atoms, bonds = [] }, index) => {
    const ids = atoms.map(([label]) => {
      const atomId = `a${next++}`;
      if (!/^[A-Z][a-z]?$/.test(label)) typed.push({ objectId: `m${index}`, atomId, label });
      return atomId;
    });
    return molecule(`m${index}`, atoms.map(([element, x, y], place) => atom(ids[place]!, /^[A-Z][a-z]?$/.test(element) ? element : "C", x, y)),
      bonds.map(([from, to, extra], place) => bond(`b${place}`, ids[from]!, ids[to]!, extra)));
  }), "m0"));
  return normalizeCommittedDocument(typed.reduce((document, { objectId, atomId, label }) => {
    const result = commitNativeAtomLabelTarget(document, { objectId, kind: "atom", atomId, distanceToPointer: 0 }, label, { literal: true });
    expect(result.refusal).toBeUndefined();
    return result.document;
  }, drawn));
}
const atomOf = (object: MoleculeObject, id: string) => object.atoms.find(candidate => candidate.id === id)!;

/** Points on the drawn letters of an atom's label beyond its round target, clear of the middle of a bond. */
function lettersOf(document: ChemDraftDocument, atomId: string): Point[] {
  const object = molecules(document).find(candidate => candidate.atoms.some(({ id }) => id === atomId))!;
  const center = atomOf(object, atomId);
  const middles = object.bonds.map(({ fromAtomId, toAtomId }) => {
    const from = atomOf(object, fromAtomId), to = atomOf(object, toAtomId);
    return { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  });
  const points = nativeAtomLabelPressBoxes(object).labels.find(label => label.atomId === atomId)!.letters.flatMap(({ x, y, width, height }) =>
    [0.15, 0.85].flatMap(along => [0.15, 0.85].map(down => ({ x: x + width * along, y: y + height * down }))))
    .filter(point => gap(point, center) > nativeAtomHitRadiusPx + 0.5 && middles.every(middle => gap(point, middle) > 3.5) &&
      molecules(document).every(({ atoms }) => atoms.every(other => gap(point, other) > nativeAtomHitRadiusPx)));
  expect(points.length, atomId).toBeGreaterThan(0);
  return points;
}
const ends = <T,>(points: T[]) => points.length > 1 ? [points[0]!, points.at(-1)!] : points;

/** What the canvas shows: the atom ringed, a bond lit, the rubber band, and which way each suggested bond points. */
function shown() {
  const band = container.querySelector(".native-freeform-bond-preview");
  const [ring] = container.querySelectorAll<SVGCircleElement>(".native-atom-hover");
  const wrapper = ring?.closest("[data-object-chrome], [data-object-id]");
  const objectId = wrapper?.getAttribute("data-object-chrome") ?? wrapper?.getAttribute("data-object-id");
  const object = nowMolecules().find(candidate => candidate.id === objectId);
  const ringed = object && ring && { x: object.x + Number(ring.getAttribute("cx")), y: object.y + Number(ring.getAttribute("cy")) };
  const suggested = [...container.querySelectorAll(".native-bond-growth-preview polygon")].map(head => {
    const [tip, left, right] = head.getAttribute("points")!.split(" ").map(pair => pair.split(",").map(Number));
    const from = (x: number, y: number) => Math.hypot(x + object!.x - ringed!.x, y + object!.y - ringed!.y);
    return from(tip![0]!, tip![1]!) < from((left![0]! + right![0]!) / 2, (left![1]! + right![1]!) / 2) ? "toward" : "away";
  });
  const line = band?.querySelector(".native-bond-freeform-line");
  const tip = band?.querySelector(".native-freeform-dative-head")?.getAttribute("points")?.split(" ")[0]?.split(",").map(Number);
  const at = (end: 1 | 2) => ({ x: Number(line!.getAttribute(`x${end}`)), y: Number(line!.getAttribute(`y${end}`)) });
  return {
    atomId: ringed && object.atoms.find(candidate => gap(candidate, ringed) < 0.01)?.id,
    bondLit: container.querySelector(".native-bond-hover") !== null,
    suggested,
    band: band ? band.outerHTML : undefined,
    look: band?.getAttribute("data-freeform-bond-style") ?? undefined,
    head: !tip ? undefined : gap({ x: tip[0]!, y: tip[1]! }, at(1)) < 0.01 ? "source" : "pointer"
  };
}

/** One gesture on a fresh window: what it showed last, what it left and said. One Undo takes it all back, and Redo returns it. */
async function gesture(tool: string, document: ChemDraftDocument, from: Point, ...path: Point[]) {
  await mount(tool, document);
  const before = nowMolecules();
  await pointer("pointermove", from);
  const hovered = shown();
  const target = await pointer("pointerdown", from);
  const pressed = shown();
  for (const point of path) await pointer("pointermove", point);
  const dragged = shown();
  await pointer("pointerup", path.at(-1) ?? from);
  const after = nowMolecules(), said = status(), changed = undoable();
  if (changed) {
    await command("edit.undo");
    expect(nowMolecules()).toEqual(before);
    expect(undoable()).toBe(false);
    await command("edit.redo");
    expect(nowMolecules()).toEqual(after);
  } else expect(after).toEqual(before);
  return { hovered, pressed, dragged, target, result: { after, said, changed, band: dragged.band } };
}

/** The new or edited bond as `kind element>element`, by the page's own atom positions, since a join renames atoms. */
function drawnBond(before: ChemDraftDocument, after: MoleculeObject[]) {
  const known = new Set(molecules(before).flatMap(object => object.bonds.map(edge => {
    const [from, to] = [atomOf(object, edge.fromAtomId), atomOf(object, edge.toAtomId)];
    return JSON.stringify([from.x, from.y, to.x, to.y, edge.order, edge.display]);
  })));
  const found = after.flatMap(object => object.bonds.flatMap(edge => {
    const [from, to] = [atomOf(object, edge.fromAtomId), atomOf(object, edge.toAtomId)];
    if (known.has(JSON.stringify([from.x, from.y, to.x, to.y, edge.order, edge.display]))) return [];
    const kind = edge.order === "hydrogen" ? "hydrogen" : edge.display?.dativeArrow ? "dative" : edge.display?.bondStyle ?? edge.order;
    return [`${kind} ${from.element}>${to.element}`];
  }));
  return found.join(", ");
}

const tools = ["tool.dashedBond", "tool.dativeBond", "tool.hydrogenBond"] as const;
const looks = { "tool.dashedBond": "dashed-single", "tool.dativeBond": "dative", "tool.hydrogenBond": "hydrogen" } as const;
const dashedStatus = "Dashed single bond: counts as a real bond. For a metal use Dative Bond.";
const hydrogenStatus = "Hydrogen bond drawn: it joins the two atoms but is not a chemical bond";
const drawnStatus = (tool: typeof tools[number], from: string, to: string) => tool === "tool.dashedBond" ? dashedStatus
  : tool === "tool.hydrogenBond" ? hydrogenStatus : `Dative bond drawn: an arrow from ${from} to ${to}`;

/** The label under test at (300, 300), an OH farther along its own molecule, and an amine of another one. */
const twoMolecules = (label: string) => pageWith(
  { atoms: [[label, 300, 300], ["C", 289, 281], ["C", 300, 262], ["C", 322, 262], ["O", 336, 281]], bonds: [[0, 1], [1, 2], [2, 3], [3, 4]] },
  { atoms: [["N", 345, 322], ["C", 364, 333]], bonds: [[0, 1]] });
const [labeled, ownOxygen, otherNitrogen] = ["a0", "a4", "a5"];
const centerOf = (document: ChemDraftDocument, atomId: string): Point =>
  molecules(document).flatMap(object => object.atoms).find(({ id }) => id === atomId)!;

describe.each(tools)("%s on the letters of a label", tool => {
  const labels = ["N", "O", "CO2CH3"] as const;

  it.each(labels)("a drag from the letters of %s, onto letters too, is the drag from atom to atom", async label => {
    const document = twoMolecules(label);
    for (const [end, element] of [[ownOxygen, "O"], [otherNitrogen, "N"]] as const) {
      const wanted = await gesture(tool, document, centerOf(document, labeled!), centerOf(document, end!));
      expect(drawnBond(document, wanted.result.after)).toBe(`${looks[tool]} ${label}>${element}`);
      expect(wanted.result.said).toBe(drawnStatus(tool, label, element));
      expect(wanted.dragged.look).toBe(looks[tool]);
      expect(wanted.result.after).toHaveLength(end === ownOxygen ? 2 : 1);
      for (const from of ends(lettersOf(document, labeled!))) for (const to of ends(lettersOf(document, end!))) {
        const name = `${from.x}, ${from.y} to ${to.x}, ${to.y}`;
        const letters = await gesture(tool, document, from, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, to);
        expect(letters.result, name).toEqual(wanted.result);
        expect([letters.hovered.atomId, letters.pressed.atomId], name).toEqual([labeled, labeled]);
      }
    }
  });

  it.each(labels)("a click on the letters of %s, and a drag from them into empty space, are those of the atom", async label => {
    const document = twoMolecules(label), center = centerOf(document, labeled!);
    const empty = { x: 280, y: 330 };
    const refused = tool === "tool.hydrogenBond";
    for (const from of ends(lettersOf(document, labeled!))) {
      // Inside the circle, in the same direction from the atom.
      const toward = 4 / gap(from, center);
      const onAtom = { x: center.x + (from.x - center.x) * toward, y: center.y + (from.y - center.y) * toward };
      for (const path of [[], [empty]]) {
        const wanted = await gesture(tool, document, onAtom, ...path);
        const letters = await gesture(tool, document, from, ...path);
        expect(letters.result, `${path.length} at ${from.x}, ${from.y}`).toEqual(wanted.result);
        expect(letters.hovered).toEqual(wanted.hovered);
        expect(letters.pressed).toEqual(wanted.pressed);
        expect(letters.hovered.atomId).toBe(labeled);
        expect(letters.result.changed).toBe(!refused);
        expect(letters.result.said).toBe(refused ? nativeHydrogenBondNeedsAtomsSentence : drawnStatus(tool, label, "C"));
        expect([letters.hovered, letters.pressed].map(({ suggested }) => suggested.length > 0)).toEqual([!refused, !refused]);
        expect(letters.dragged.look).toBe(refused || path.length === 0 ? undefined : looks[tool]);
        if (refused) expect([letters.dragged.band, letters.dragged.suggested]).toEqual([undefined, []]);
        else expect(drawnBond(document, letters.result.after)).toBe(`${looks[tool]} ${label}>C`);
      }
    }
  });

  it.each(Object.keys(kindBond) as Kind[])("a drag along a bond (%s), begun or let go on letters, is the drag from atom to atom", async kind => {
    const document = pageWith({ atoms: [["N", 300, 300], ["N", 322, 300]], bonds: [[0, 1, kindBond[kind]]] });
    const click = await gesture(tool, document, { x: 311, y: 300 });
    const refused = kind === "double" && tool !== "tool.hydrogenBond";
    for (const [from, to] of [["a0", "a1"], ["a1", "a0"]] as const) {
      const [start, end] = [centerOf(document, from), centerOf(document, to)];
      const wanted = await gesture(tool, document, start, end);
      expect(wanted.result.after.map(({ atoms, bonds }) => [atoms.length, bonds.length])).toEqual([[2, 1]]);
      // A dative drag says which way the arrow points; every other edit is the click's own.
      if (tool === "tool.dativeBond" && !refused) {
        const [arrow] = wanted.result.after[0]!.bonds;
        expect(arrow).toMatchObject(kind === "old dative" ? { fromAtomId: "a0", toAtomId: "a1" } : { fromAtomId: from, toAtomId: to });
        expect(wanted.dragged.head).toBe(arrow!.toAtomId === to ? "pointer" : "source");
      } else expect({ ...wanted.result, band: undefined }).toEqual({ ...click.result, band: undefined });
      expect(wanted.dragged.band).toBeDefined();
      expect(wanted.dragged.look).toBe(refused ? undefined : looks[tool]);
      if (refused) {
        expect(wanted.dragged.head).toBeUndefined();
        expect([wanted.result.changed, wanted.result.said])
          .toEqual([false, `A ${tool === "tool.dashedBond" ? "dashed single" : "dative"} bond can only be drawn on a single bond`]);
      }
      const [offStart] = lettersOf(document, from), [offEnd] = lettersOf(document, to);
      for (const [name, first, last] of [["from letters", offStart!, end], ["to letters", start, offEnd!], ["between letters", offStart!, offEnd!]] as const) {
        expect((await gesture(tool, document, first, last)).result, `${name}, ${from} to ${to}`).toEqual(wanted.result);
      }
    }
  });

  it("a click where the bond beside a label is lit changes that bond, whichever element the browser gives the press to", async () => {
    const amine = pageWith({ atoms: [["N", 300, 300], ["C", 278, 300]], bonds: [[0, 1]] });
    const hydroxylamine = pageWith({ atoms: [["N", 300, 300], ["O", 278, 300]], bonds: [[0, 1]] });
    for (const [document, line, others] of [
      [amine, { x: 286.8, y: 300 }, [{ x: 288.5, y: 298.5 }, { x: 288.5, y: 295.5 }, { x: 288, y: 305 }]],
      // Both letters reach over the middle, which stays the bond's.
      [hydroxylamine, { x: 289, y: 300 }, [{ x: 290, y: 301.5 }, { x: 288, y: 298 }]]
    ] as const) {
      const onLine = await gesture(tool, document, line);
      expect(onLine.hovered).toMatchObject({ bondLit: true, suggested: [] });
      expect(drawnBond(document, onLine.result.after)).toBe(`${looks[tool]} N>${document === amine ? "C" : "O"}`);
      for (const point of others) {
        const beside = await gesture(tool, document, point);
        expect(beside.hovered, `${point.x}, ${point.y}`).toMatchObject({ bondLit: true, suggested: [] });
        expect(beside.result, `${point.x}, ${point.y}`).toEqual(onLine.result);
        if (document === amine) expect([onLine.target === page(), beside.target === page()]).toEqual([false, true]);
      }
    }
  });

  it("a drag from the empty page let go on letters is one let go on the atom", async () => {
    for (const label of ["N", "AlH3"]) {
      const document = pageWith({ atoms: [[label, 300, 300]] }), start = { x: 340, y: 320 };
      const wanted = await gesture(tool, document, start, centerOf(document, "a0"));
      const none = tool === "tool.hydrogenBond";
      expect([wanted.result.changed, wanted.result.said]).toEqual([!none, none ? nativeHydrogenBondNeedsAtomsSentence : drawnStatus(tool, "C", label)]);
      for (const point of ends(lettersOf(document, "a0"))) {
        expect((await gesture(tool, document, start, point)).result, `${label} at ${point.x}, ${point.y}`).toEqual(wanted.result);
      }
    }
  });
});

describe("the Dative Bond tool on the letters of a metal's label", () => {
  it.each(["AlH3", "PtCl2"])("%s: the suggested bond and the band point where the release does", async label => {
    const document = pageWith({ atoms: [[label, 300, 300]] }, { atoms: [["N", 350, 310], ["C", 369, 321]], bonds: [[0, 1]] });
    const nitrogen = centerOf(document, "a1");
    for (const point of ends(lettersOf(document, "a0"))) {
      for (const [name, start, path] of [
        ["a click", point, []], ["into empty space", point, [{ x: 290, y: 340 }]], ["onto the N", point, [nitrogen]], ["from the N", nitrogen, [point]]
      ] as const) {
        const { hovered, pressed, dragged, result } = await gesture("tool.dativeBond", document, start, ...path);
        const pointsAtLabel = drawnBond(document, result.after).endsWith(`>${label}`);
        // PtCl2 has no one symbol a V3000 file could state, so the tool does not read it as a metal.
        if (label === "AlH3" || name === "from the N") expect(pointsAtLabel, name).toBe(true);
        expect(result.said, name).toBe(`Dative bond drawn: an arrow from ${/^dative (.*)>(.*)$/.exec(drawnBond(document, result.after))!.slice(1).join(" to ")}`);
        const labelIsSource = name !== "from the N";
        if (labelIsSource) expect(new Set([...hovered.suggested, ...pressed.suggested]).size, name).toBe(1);
        if (path.length === 0) expect(hovered.suggested[0], name).toBe(pointsAtLabel ? "toward" : "away");
        else expect(dragged.head, name).toBe(pointsAtLabel === labelIsSource ? "source" : "pointer");
      }
    }
  });
});
