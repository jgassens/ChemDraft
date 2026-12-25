// @vitest-environment jsdom

// What the first review of the three bond tools found, through real pointer events: the Dative preview
// points where the release draws, an edit that will be refused has no preview of its own, and the
// status of a new bond names its kind. The same findings as functions are in threeBondFixes.test.ts.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isHydrogenBond, type ChemDraftDocument, type MoleculeBond, type MoleculeObject, type Point } from "@chemdraft/chem-core";
import { MainWindow } from "./MainWindow";
import { normalizeCommittedDocument } from "./documentWorkflow";
import { atom, bond, molecule, molecules, pageOf, pastedRacemicButanolAndWater, racemicButanolAndWater } from "./testSupport/threeBondFixtures";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class TestResizeObserver { observe() {} unobserve() {} disconnect() {} }
const captureMethods = ["setPointerCapture", "releasePointerCapture", "hasPointerCapture"] as const;

let root: Root;
let container: HTMLDivElement;
let descriptors: Array<PropertyDescriptor | undefined>;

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

const nowMolecules = () => molecules(window.__CHEMDRAFT_AGENT__!.snapshot().document);
const status = () => container.querySelector("[data-status-message]")?.textContent ?? "";
const command = (id: string) => act(async () => { await window.__CHEMDRAFT_AGENT__!.command(id); });
const pageElement = () => container.querySelector<HTMLElement>(".page")!;
const wrapperOf = (object: MoleculeObject) => container.querySelector<HTMLElement>(`[data-object-id="${object.id}"]`)!;
let mounts = 0;

async function mount(tool: string, initialDocument: ChemDraftDocument) {
  mounts += 1;
  await act(async () => root.render(createElement(MainWindow, {
    key: mounts, initialDocument, initialActiveToolCommandId: tool, initialCrosshairsVisible: false, initialRulersVisible: false,
    initialPaletteMode: "hidden", nativePalette: true
  })));
  const rect = { x: 0, y: 0, left: 0, top: 0, right: 792, bottom: 612, width: 792, height: 612, toJSON: () => ({}) } as DOMRect;
  for (const element of container.querySelectorAll<HTMLElement>(".page, .canvas-region")) element.getBoundingClientRect = () => rect;
}

async function pointer(type: "pointerdown" | "pointermove" | "pointerup", point: Point, target: Element, held = true) {
  await act(async () => {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" || !held ? 0 : 1, clientX: point.x, clientY: point.y
    });
    Object.defineProperties(event, { pointerId: { value: 7 }, pointerType: { value: "mouse" }, isPointer: { value: true }, isPrimary: { value: true } });
    target.dispatchEvent(event);
  });
}
const click = async (point: Point, target: Element) => {
  await pointer("pointerdown", point, target);
  await pointer("pointerup", point, target);
};

type Atom = [element: string, x: number, y: number];
/** A page of molecule objects, each its atoms `a0`, `a1`… (numbered over the page) and its bonds. */
function pageWith(...objects: { atoms: Atom[]; bonds?: [number, number, Partial<MoleculeBond>?][] }[]): ChemDraftDocument {
  let next = 0;
  return normalizeCommittedDocument(pageOf(objects.map(({ atoms, bonds = [] }, index) => {
    const ids = atoms.map(() => `a${next++}`);
    return molecule(`m${index}`, atoms.map(([element, x, y], place) => atom(ids[place]!, element, x, y)),
      bonds.map(([from, to, extra], place) => bond(`b${place}`, ids[from]!, ids[to]!, extra)));
  }), "m0"));
}
const elementOf = (object: MoleculeObject, id: string) => object.atoms.find(candidate => candidate.id === id)!;
const near = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y) < 0.5;

/** The rubber band as drawn: which end its head is at, and its own look. */
function band() {
  const element = container.querySelector(".native-freeform-bond-preview");
  const line = element?.querySelector(".native-bond-freeform-line");
  const tip = element?.querySelector(".native-freeform-dative-head")?.getAttribute("points")?.split(" ")[0]?.split(",").map(Number);
  const at = (end: 1 | 2) => ({ x: Number(line!.getAttribute(`x${end}`)), y: Number(line!.getAttribute(`y${end}`)) });
  const point = tip && { x: tip[0]!, y: tip[1]! };
  return {
    shown: element !== null,
    head: !point ? "none" : near(point, at(1)) ? "source" : near(point, at(2)) ? "pointer" : "elsewhere",
    markup: element?.outerHTML
  };
}

/** One drag from an atom to a point: the band before the release and the document after it. */
async function dragFrom(tool: string, document: ChemDraftDocument, from: { molecule: number; atom: number }, to: Point) {
  await mount(tool, document);
  const before = nowMolecules();
  const source = before[from.molecule]!;
  const start = source.atoms[from.atom]!;
  await pointer("pointerdown", start, wrapperOf(source));
  await pointer("pointermove", to, wrapperOf(source));
  const shown = band();
  await pointer("pointerup", to, wrapperOf(source));
  return { before, start, shown, after: nowMolecules(), status: status() };
}

describe("the Dative preview points where the release draws", () => {
  const pairs = [["Pt", "Zn"], ["Zn", "Pt"], ["N", "Pt"], ["Pt", "N"], ["N", "B"], ["B", "N"], ["NH3", "Pt"], ["Pt", "NH3"], ["AlH3", "N"], ["N", "AlH3"]] as const;
  /** Which end of the drag the released arrow points at. */
  const acceptorEnd = (after: MoleculeObject[], start: Point) => {
    const object = after.find(candidate => candidate.bonds.some(edge => edge.display?.dativeArrow))!;
    const arrow = object.bonds.find(edge => edge.display?.dativeArrow)!;
    return near(elementOf(object, arrow.toAtomId), start) ? "source" : "pointer";
  };

  it.each(pairs)("a drag from %s to %s, in the same molecule, along a bond and to another molecule", async (first, second) => {
    const documents = {
      "another molecule": pageWith({ atoms: [[first, 300, 300]] }, { atoms: [[second, 330, 300]] }),
      "another molecule with atoms of its own": pageWith({ atoms: [[first, 300, 300], ["C", 281, 311]], bonds: [[0, 1]] },
        { atoms: [["C", 349, 311], ["C", 368, 300], [second, 330, 300]], bonds: [[0, 1], [0, 2]] }),
      "the same molecule": pageWith({ atoms: [[first, 300, 300], ["C", 300, 330], ["C", 330, 330], [second, 330, 300]], bonds: [[0, 1], [1, 2], [2, 3]] }),
      "a bond of its own": pageWith({ atoms: [[first, 300, 300], [second, 330, 300]], bonds: [[0, 1]] }),
      "an old dashed bond": pageWith({ atoms: [[first, 300, 300], [second, 330, 300]], bonds: [[1, 0, { display: { bondStyle: "dashed" } }]] })
    };
    for (const [name, document] of Object.entries(documents)) {
      const { shown, after, start } = await dragFrom("tool.dativeBond", document, { molecule: 0, atom: 0 }, { x: 330, y: 300 });
      expect(shown.head, name).toBe(acceptorEnd(after, start));
      if (first === "Pt" && second === "N") expect(shown.head, name).toBe("source");
    }
  }, 30_000);

  it("a drag into empty space, off a metal and off any other atom", async () => {
    for (const [element, head] of [["Pt", "source"], ["N", "pointer"], ["C", "pointer"], ["AlH3", "source"], ["NH3", "pointer"]] as const) {
      const { shown, after, start } = await dragFrom("tool.dativeBond", pageWith({ atoms: [[element, 300, 300]] }), { molecule: 0, atom: 0 }, { x: 340, y: 340 });
      expect([shown.head, acceptorEnd(after, start)], element).toEqual([head, head]);
    }
  });

  /** Each suggested bond before a click: whether its head points at the atom or away from it. */
  const suggestions = (center: Point, object: MoleculeObject) => [...container.querySelectorAll(".native-bond-growth-preview polygon")].map(head => {
    const [tip, left, right] = head.getAttribute("points")!.split(" ").map(pair => pair.split(",").map(Number));
    const distance = (x: number, y: number) => Math.hypot(x + object.x - center.x, y + object.y - center.y);
    return distance(tip![0]!, tip![1]!) < distance((left![0]! + right![0]!) / 2, (left![1]! + right![1]!) / 2) ? "at the atom" : "away";
  });

  it.each(["Pt", "Zn", "AlH3", "N", "C", "NH3"])("the bond suggested over %s before a click, and while the button is down, is the one the click draws", async element => {
    for (const document of [pageWith({ atoms: [[element, 300, 300]] }), pageWith({ atoms: [[element, 300, 300], ["C", 281, 311]], bonds: [[0, 1]] })]) {
      await mount("tool.dativeBond", document);
      const [object] = nowMolecules();
      const center = object!.atoms[0]!;
      await pointer("pointermove", center, pageElement(), false);
      const hovered = suggestions(center, object!);
      await pointer("pointerdown", center, wrapperOf(object!));
      const pressed = suggestions(center, object!);
      await pointer("pointerup", center, wrapperOf(object!));
      const drawn = nowMolecules()[0]!;
      const arrow = drawn.bonds.find(edge => edge.display?.dativeArrow)!;
      const expected = arrow.toAtomId === center.id ? "at the atom" : "away";
      expect(hovered.length).toBeGreaterThan(0);
      expect([new Set(hovered), new Set(pressed)]).toEqual([new Set([expected]), new Set([expected])]);
      expect(expected).toBe(["Pt", "Zn", "AlH3"].includes(element) ? "at the atom" : "away");
    }
  });

  it("a click that joins an atom already where the bond would end shows that arrow", async () => {
    for (const [first, second, expected] of [["Pt", "N", "at the atom"], ["N", "Pt", "away"], ["Pt", "Zn", "away"]] as const) {
      // An atom in every direction the click can take, so it joins one of them.
      const around = Array.from({ length: 11 }, (_, index): Atom => [second, 300 + 22 * Math.cos((index + 1) * Math.PI / 6), 300 + 22 * Math.sin((index + 1) * Math.PI / 6)]);
      await mount("tool.dativeBond", pageWith({ atoms: [[first, 300, 300], ["C", 322, 300], ...around], bonds: [[0, 1]] }));
      const [object] = nowMolecules();
      const center = object!.atoms[0]!;
      await pointer("pointermove", center, pageElement(), false);
      const hovered = suggestions(center, object!);
      await click(center, wrapperOf(object!));
      const drawn = nowMolecules()[0]!;
      const arrow = drawn.bonds.find(edge => edge.display?.dativeArrow)!;
      expect(drawn.atoms, `${first} to ${second}`).toHaveLength(13);
      expect([arrow.toAtomId === center.id ? "at the atom" : "away", new Set(hovered)], `${first} to ${second}`).toEqual([expected, new Set([expected])]);
    }
  });
});

describe("no preview of an edit that will be refused", () => {
  const cases = [
    ["tool.dashedBond", "double", "A dashed single bond can only be drawn on a single bond"],
    ["tool.dashedBond", "triple", "A dashed single bond can only be drawn on a single bond"],
    ["tool.dashedBond", "aromatic", "A dashed single bond can only be drawn on a single bond"],
    ["tool.dativeBond", "double", "A dative bond can only be drawn on a single bond"],
    ["tool.dativeBond", "triple", "A dative bond can only be drawn on a single bond"],
    ["tool.dativeBond", "aromatic", "A dative bond can only be drawn on a single bond"],
    ["tool.hydrogenBond", "aromatic", "A hydrogen bond cannot replace an aromatic bond"]
  ] as const;

  it.each(cases)("%s dragged along a(n) %s bond shows the plain band, and the release says why", async (tool, order, refusal) => {
    const page = () => pageWith({ atoms: [["C", 300, 300], ["C", 330, 300]], bonds: [[0, 1, { order }]] });
    const plain = await dragFrom("tool.bond", page(), { molecule: 0, atom: 0 }, { x: 330, y: 300 });
    const refused = await dragFrom(tool, page(), { molecule: 0, atom: 0 }, { x: 330, y: 300 });
    expect(refused.shown).toEqual(plain.shown);
    expect(refused.shown).toMatchObject({ shown: true, head: "none" });
    expect(refused.status).toBe(refusal);
    expect(refused.after).toEqual(refused.before);
  });

  it("an edit the tool can make keeps the tool's own band", async () => {
    for (const [tool, order, look] of [["tool.dashedBond", "single", "dashed-single"], ["tool.dativeBond", "single", "dative"], ["tool.hydrogenBond", "double", "hydrogen"]] as const) {
      const { shown } = await dragFrom(tool, pageWith({ atoms: [["C", 300, 300], ["C", 330, 300]], bonds: [[0, 1, { order }]] }), { molecule: 0, atom: 0 }, { x: 330, y: 300 });
      expect(shown.markup, tool).toContain(`data-freeform-bond-style="${look}"`);
    }
  });
});

describe("the status of a newly drawn bond names its kind", () => {
  const dashed = "Dashed single bond: counts as a real bond. For a metal use Dative Bond.";
  const hydrogen = "Hydrogen bond drawn: it joins the two atoms but is not a chemical bond";
  const ring = () => pageWith({ atoms: [["N", 300, 300], ["C", 300, 330], ["C", 330, 330], ["Pt", 330, 300]], bonds: [[0, 1], [1, 2], [2, 3]] });
  const roads: Record<string, (tool: string) => Promise<string>> = {
    "a click on an atom": async tool => {
      await mount(tool, pageWith({ atoms: [["N", 300, 300]] }));
      await click(nowMolecules()[0]!.atoms[0]!, wrapperOf(nowMolecules()[0]!));
      return status();
    },
    "a drag from an atom": async tool => (await dragFrom(tool, pageWith({ atoms: [["N", 300, 300]] }), { molecule: 0, atom: 0 }, { x: 340, y: 340 })).status,
    "a drag onto an atom of the same molecule": async tool => (await dragFrom(tool, ring(), { molecule: 0, atom: 0 }, { x: 330, y: 300 })).status,
    "a drag onto another molecule": async tool => (await dragFrom(tool, pageWith({ atoms: [["N", 300, 300]] }, { atoms: [["Pt", 330, 300]] }), { molecule: 0, atom: 0 }, { x: 330, y: 300 })).status,
    "a drag on the empty page": async tool => {
      await mount(tool, pageWith({ atoms: [["N", 100, 100]] }));
      await pointer("pointerdown", { x: 400, y: 400 }, pageElement());
      await pointer("pointermove", { x: 440, y: 400 }, pageElement());
      await pointer("pointerup", { x: 440, y: 400 }, pageElement());
      return status();
    },
    "a drag from the empty page onto an atom": async tool => {
      await mount(tool, pageWith({ atoms: [["N", 300, 300]] }));
      await pointer("pointerdown", { x: 340, y: 300 }, pageElement());
      await pointer("pointermove", { x: 300, y: 300 }, pageElement());
      await pointer("pointerup", { x: 300, y: 300 }, pageElement());
      return status();
    }
  };
  const said = async (tool: string) => {
    const texts: Record<string, string> = {};
    for (const [name, road] of Object.entries(roads)) texts[name] = await road(tool);
    return texts;
  };

  it("the Dashed Bond tool, on every road", async () => {
    expect(await said("tool.dashedBond")).toEqual(Object.fromEntries(Object.keys(roads).map(name => [name, dashed])));
  });

  it("the Dative Bond tool names the two elements, donor first, on every road", async () => {
    expect(await said("tool.dativeBond")).toEqual({
      "a click on an atom": "Dative bond drawn: an arrow from N to C",
      "a drag from an atom": "Dative bond drawn: an arrow from N to C",
      "a drag onto an atom of the same molecule": "Dative bond drawn: an arrow from N to Pt",
      "a drag onto another molecule": "Dative bond drawn: an arrow from N to Pt",
      "a drag on the empty page": "Dative bond drawn: an arrow from C to C",
      "a drag from the empty page onto an atom": "Dative bond drawn: an arrow from C to N"
    });
    const reversed = await dragFrom("tool.dativeBond", pageWith({ atoms: [["Pt", 300, 300]] }, { atoms: [["N", 330, 300]] }), { molecule: 0, atom: 0 }, { x: 330, y: 300 });
    expect(reversed.status).toBe("Dative bond drawn: an arrow from N to Pt");
  });

  it("the Hydrogen Bond tool, between two atoms of one molecule", async () => {
    expect(await roads["a drag onto an atom of the same molecule"]!("tool.hydrogenBond")).toBe(hydrogen);
  });

  it("the other bond tools keep their texts", async () => {
    for (const [tool, label] of [["tool.bond", "single bond"], ["tool.wedgeBond", "solid wedge bond"]] as const) {
      expect(await said(tool), tool).toEqual({
        "a click on an atom": `Inserted ${label} molecule`,
        "a drag from an atom": "Placed freeform carbon bond; molecule has 2 atoms",
        "a drag onto an atom of the same molecule": "Connected carbon atoms; molecule has 4 atoms",
        "a drag onto another molecule": "Placed freeform carbon bond; molecule has 2 atoms",
        "a drag on the empty page": `Inserted rotated ${label} molecule`,
        "a drag from the empty page onto an atom": "Placed freeform carbon bond; molecule has 2 atoms"
      });
    }
  });
});

describe("a hydrogen bond drawn in a pasted racemic structure", () => {
  it("keeps the stored V3000 text; Undo and Redo restore each state exactly", async () => {
    const pasted = normalizeCommittedDocument(pastedRacemicButanolAndWater());
    const oxygens = molecules(pasted)[0]!.atoms.map((candidate, index) => ({ candidate, index })).filter(({ candidate }) => candidate.element === "O");
    const { before, after } = await dragFrom("tool.hydrogenBond", pasted, { molecule: 0, atom: oxygens[0]!.index }, oxygens[1]!.candidate);
    expect(after).toHaveLength(1);
    expect(after[0]!.bonds.filter(isHydrogenBond)).toHaveLength(1);
    expect([before[0]!.structure, after[0]!.structure]).toEqual([racemicButanolAndWater, racemicButanolAndWater]);
    await command("edit.undo");
    expect(nowMolecules()).toEqual(before);
    await command("edit.redo");
    expect(nowMolecules()).toEqual(after);
  });
});
