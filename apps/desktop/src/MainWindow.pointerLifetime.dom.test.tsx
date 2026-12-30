// @vitest-environment jsdom
/**
 * What a key or a press acts on is what a fresh lookup at the pointer gives (review of step Q): a kept keyboard aim dies
 * with the edit, undo, redo or document replacement that follows it; every tool change and every camera change asks
 * again at the pointer's resting place; the eraser reaches a foreground label over a hidden-drawing model and takes the
 * label painted on top; blank paper takes no bond.
 */
import { applyPatches, createEmptyDocument, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { nativeAtomLabelPressBoxes, nativeDrawnBondLines, storedModel3dOnPage } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as storedModel, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { commitNativeAtomLabelTarget, createPhase4Document, insertNativeTextObject, selectDocumentObjects } from "./documentWorkflow";
import { benzeneChain, exposedBond, largeLabelStub, objectOverMolecule, shortLabelBond, subscriptLabels } from "./pointerGrid/drawings";
import { installGlobals, MountedWindow, setClockAdvance, uninstallGlobals } from "./pointerGrid/harness";
import { commitUserEditForTests } from "./testing/userEditCommit";

const counted = vi.hoisted(() => ({ conversions: 0, resolutions: 0, inputs: [] as Array<{ point: { x: number; y: number }; scale: number; tool: string; surface: unknown; document: unknown; result: unknown }> }));
vi.mock("./documentWindow/gestures/viewportHelpers", async original => {
  const actual = await original<typeof import("./documentWindow/gestures/viewportHelpers")>();
  return { ...actual, pagePointFromRenderedPageRect: (...args: Parameters<typeof actual.pagePointFromRenderedPageRect>) => {
    counted.conversions += 1;
    return actual.pagePointFromRenderedPageRect(...args);
  } };
});
vi.mock("./interaction/pointerResolver", async original => {
  const actual = await original<typeof import("./interaction/pointerResolver")>();
  return { ...actual, resolvePointer: (...args: Parameters<typeof actual.resolvePointer>) => {
    counted.resolutions += 1;
    const result = actual.resolvePointer(...args);
    const [input] = args;
    counted.inputs.push({ point: input.point, scale: input.scale, tool: input.tool, surface: input.surface, document: input.document, result });
    return result;
  } };
});
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
vi.mock("@scena/react-ruler", () => ({ default: () => null }));

beforeAll(() => { installGlobals(vi); setClockAdvance(() => vi.setSystemTime(Date.now() + 1000)); });
afterAll(() => uninstallGlobals(vi));

type Point = { x: number; y: number };
const moleculeOf = (document: ChemDraftDocument, id = "m1"): MoleculeObject =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule" && object.id === id)!;
const atomOf = (document: ChemDraftDocument, atomId: string, id = "m1") => moleculeOf(document, id).atoms.find(atom => atom.id === atomId);

async function withWindow(document: ChemDraftDocument, tool: string, run: (window: MountedWindow) => Promise<void>) {
  const window = new MountedWindow();
  try {
    await window.mount(document, tool);
    await run(window);
  } finally {
    await window.unmount();
  }
}

/** The document with the molecule moved `dx` to the right: the same atoms and ids, elsewhere. */
function moved(document: ChemDraftDocument, dx: number): ChemDraftDocument {
  const page = document.pages[0]!;
  return {
    ...document,
    pages: [{ ...page, objects: page.objects.map(object => object.type !== "molecule" ? object
      : { ...object, atoms: object.atoms.map(atom => ({ ...atom, x: atom.x + dx })) }) }, ...document.pages.slice(1)]
  };
}

/** The middle of the last letter of OCH3 on a6: past the atom's circle, on the label's outer letters. */
function outerLetters(document: ChemDraftDocument): Point {
  const label = nativeAtomLabelPressBoxes(moleculeOf(document)).labels.find(candidate => candidate.atomId === "a6")!;
  const box = label.letters.at(-1)!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

const commit = async (document: ChemDraftDocument, label: string) => {
  let committed = false;
  await act(async () => { committed = commitUserEditForTests(document, label); });
  expect(committed, label).toBe(true);
};

describe("a keyboard aim kept after a key", () => {
  const drawing = () => subscriptLabels.build();

  it("is gone after an unrelated committed edit that moves the molecule from the pointer", async () => {
    await withWindow(drawing(), "tool.select", async window => {
      const point = outerLetters(drawing());
      await window.hover(point);
      expect(window.readHover()).toBe("atom m1:a6");
      await window.key("s");
      expect(atomOf(window.document(), "a6")?.element).toBe("S");
      // The key's own edit keeps the atom aimed, so the next key can follow it.
      expect(window.readHover()).toBe("atom m1:a6");
      await commit(moved(window.document(), 80), "Move molecule");
      // 80 px away from the pointer: nothing is under it, nothing is lit, and a key acts on nothing.
      expect(window.readHover()).toBe("none");
      await window.key("n");
      expect(atomOf(window.document(), "a6")?.element).toBe("S");
    });
  }, 30_000);

  it("is gone after the document is replaced, where a drawing with the same ids is installed", async () => {
    await withWindow(drawing(), "tool.select", async window => {
      await window.hover(outerLetters(drawing()));
      await window.key("s");
      expect(window.readHover()).toBe("atom m1:a6");
      await window.command("document.new");
      expect(window.document().pages[0]!.objects).toHaveLength(0);
      const installed = moved(drawing(), 80);
      await commit(installed, "Install a drawing");
      expect(atomOf(window.document(), "a6")?.element).toBe("OCH3");
      expect(window.readHover()).toBe("none");
      await window.key("n");
      expect(atomOf(window.document(), "a6")?.element).toBe("OCH3");
    });
  }, 30_000);

  it("is gone after undo and after redo, which ask the pointer's resting place again", async () => {
    await withWindow(drawing(), "tool.select", async window => {
      await window.hover(outerLetters(drawing()));
      await window.key("s");
      await window.command("edit.undo");
      expect(atomOf(window.document(), "a6")?.element).toBe("OCH3");
      expect(window.readHover()).toBe("atom m1:a6");
      await window.command("edit.redo");
      expect(atomOf(window.document(), "a6")?.element).toBe("S");
      // The S is a bare letter inside the atom's circle; the outer letters are blank paper now.
      expect(window.readHover()).toBe("none");
      await window.key("n");
      expect(atomOf(window.document(), "a6")?.element).toBe("S");
    });
  }, 30_000);
});

describe("a tool change at a resting pointer", () => {
  const drawing = () => subscriptLabels.build();

  /** What the window shows and has done after `tool` is picked (with `first` in hand before, or mounted with it) and the
   * pointer is on the outer letters of OCH3 and pressed. */
  async function afterTool(tool: string, first?: string) {
    let result: { hover: string; element: string | undefined; charge: number | undefined; editor: boolean } | undefined;
    await withWindow(drawing(), first ?? tool, async window => {
      const point = outerLetters(drawing());
      await window.hover(point);
      if (first) await window.useTool(tool, false);
      const hover = window.readHover();
      await window.click(point);
      const atom = atomOf(window.document(), "a6");
      result = { hover, element: atom?.element, charge: atom?.formalCharge,
        editor: window.container.querySelector('[data-atom-label-editor="true"]') !== null };
    });
    return result!;
  }

  it.each(["tool.plus", "tool.atom", "tool.bond", "tool.eraser"])("%s from the Select tool lights and acts on what it does when it was in hand all along", async tool => {
    const fresh = await afterTool(tool);
    expect(await afterTool(tool, "tool.select")).toEqual(fresh);
  }, 30_000);

  it("the positive charge tool lights nothing where it finds nothing, whatever the Select tool had lit", async () => {
    expect((await afterTool("tool.plus")).hover).toBe("none");
    expect((await afterTool("tool.plus", "tool.select")).hover).toBe("none");
  }, 30_000);

  it("the atom tool opens no editor from the Select tool's target", async () => {
    expect((await afterTool("tool.atom", "tool.select")).editor).toBe((await afterTool("tool.atom")).editor);
  }, 30_000);
});

describe("a camera change at a resting pointer", () => {
  it("lights what a fresh lookup gives at the new zoom, and a press takes the same", async () => {
    const drawing = benzeneChain.build();
    await withWindow(drawing, "tool.select", async window => {
      const [first, second] = moleculeOf(drawing).atoms;
      const middle = { x: (first!.x + second!.x) / 2, y: (first!.y + second!.y) / 2 };
      const length = Math.hypot(second!.x - first!.x, second!.y - first!.y);
      // 7 page units from the bond's line: inside its 8 px reach at 100 %, outside it from about 115 %.
      const point = { x: middle.x - 7 * (second!.y - first!.y) / length, y: middle.y + 7 * (second!.x - first!.x) / length };
      const page = window.page() as HTMLElement;
      const scale = () => (window.snapshot().viewport as { scale: number }).scale;
      // A zoom about the pointer keeps the page point under it where it was.
      page.getBoundingClientRect = () => {
        const left = point.x * (1 - scale()), top = point.y * (1 - scale());
        return { x: left, y: top, left, top, width: 792 * scale(), height: 612 * scale(), right: left + 792 * scale(), bottom: top + 612 * scale(), toJSON: () => ({}) };
      };
      await window.hover(point);
      expect(window.readHover()).toBe("bond m1:b1");
      await window.command("view.zoomIn");
      expect(scale()).toBeGreaterThan(1.2);
      expect(window.readHover()).toBe("none");
      await window.click(point);
      expect(window.snapshot().selectedNativeMoleculePart).toBeUndefined();
    });
  }, 30_000);
});

describe("hover then press on the painted stub of a short bond to an OH, at every zoom", () => {
  // C-C-OH at the app's bond length and the normal label size: the OH's box leaves the C-O bond (b2) a 7 px stub from the bare
  // carbon a2, inside a2's round target (8 page units at every zoom, where the bond's reach is 8 screen pixels).
  const drawing = () => commitNativeAtomLabelTarget(shortLabelBond.build(), { kind: "atom", objectId: "m1", atomId: "a3", distanceToPointer: 0 }, "OH").document;
  const points = (document: ChemDraftDocument) => {
    const [, corner, oxygen] = moleculeOf(document).atoms as [unknown, Point, Point];
    const [line] = nativeDrawnBondLines(moleculeOf(document), "b2");
    const length = Math.hypot(line!.to.x - corner.x, line!.to.y - corner.y);
    const unit = { x: (line!.to.x - corner.x) / length, y: (line!.to.y - corner.y) / length };
    const along = (fraction: number, side = 0) => ({ x: corner.x + unit.x * length * fraction - unit.y * side, y: corner.y + unit.y * length * fraction + unit.x * side });
    const letter = nativeAtomLabelPressBoxes(moleculeOf(document)).labels.find(label => label.atomId === "a3")!.letters[0]!;
    return {
      "the corner's own part of the stub": { at: along(0.15), expected: "atom m1:a2" },
      "the far half of the stub": { at: along(0.85), expected: "bond m1:b2" },
      "the label's letters": { at: { x: letter.x + letter.width / 2, y: letter.y + letter.height / 2 }, expected: "atom m1:a3" },
      "blank paper off the stroke": { at: along(0.85, 9), expected: "none" },
      oxygen
    };
  };

  /** The element the browser named, by what the resolver reads off it (the window draws the catchers again between the move and the
   * press, so the element itself is a new one). */
  const describeSurface = (surface: unknown) => {
    const element = surface instanceof Element ? surface : undefined, catcher = element?.closest("[data-hit-target]");
    return `${element?.tagName} ${catcher?.getAttribute("data-hit-target")} ${catcher?.getAttribute("data-atom-id") ?? catcher?.getAttribute("data-bond-id")}`;
  };

  describe.each([1, 2, 3, 4])("at %s00 %", zoom => {
    describe.each(["tool.select", "tool.lasso", "tool.art.directEdit", "tool.eraser"])("%s", tool => {
      it("lights what a press there takes, from one resolver call with the same inputs", async () => {
        const document = drawing(), { oxygen: _oxygen, ...named } = points(document);
        const window = new MountedWindow();
        try {
          await window.mount(document, tool, { zoom, zoomAbout: { x: 305, y: 295 } });
          for (const [name, { at, expected }] of Object.entries(named)) {
            counted.inputs.length = 0;
            await window.hover(at);
            const lit = window.readHover(), hovered = counted.inputs.at(-1)!;
            counted.inputs.length = 0;
            const { press } = await window.press(at);
            // The press's own resolution: the first one at the point (a later one, at the release, is of the drawing the press
            // changed: the eraser has taken the part by then, and the release goes to the page).
            const [first] = counted.inputs.filter(input => input.tool === hovered.tool && input.point.x === hovered.point.x && input.point.y === hovered.point.y);
            expect(lit, `${name}: what lights`).toBe(expected);
            expect(press, `${name}: what a press takes`).toBe(lit);
            // Hover and press asked the one resolver, for the same point, at the same zoom, on the same catcher.
            expect(first, `${name}: the press asked the resolver`).toBeDefined();
            expect(first!.scale, name).toBe(zoom);
            expect(describeSurface(first!.surface), name).toBe(describeSurface(hovered.surface));
            expect(first!.result, name).toEqual(hovered.result);
          }
        } finally {
          await window.unmount();
        }
      }, 60_000);
    });
  });
});

describe("outward along a short bond from a bare carbon to a large OH with a background", () => {
  // C-C-OH, the OH at label font size 20 on a yellow background: the bond b2 from the bare carbon a2 is painted as a short stub
  // that ends a clearance short of the OH's box, inside a2's round target. Going out along it, the carbon comes first, then
  // the bond, then the label's atom; never the carbon again in the clearance before the box.
  const drawing = () => {
    const base = shortLabelBond.build();
    const styled: ChemDraftDocument = { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object => object.type !== "molecule" ? object
      : { ...object, style: { ...object.style, atomLabelFontSizePx: 20, atomLabelBackgroundColor: "#ffff00" } }) }] };
    return commitNativeAtomLabelTarget(styled, { kind: "atom", objectId: "m1", atomId: "a3", distanceToPointer: 0 }, "OH").document;
  };

  it.each([1, 2, 3])("at %s00 %, the Select tool lights and takes carbon, bond, then the label's atom", async zoom => {
    const document = drawing();
    const [, corner, oxygen] = moleculeOf(document).atoms as [unknown, Point, Point];
    const length = Math.hypot(oxygen.x - corner.x, oxygen.y - corner.y);
    const along = (distance: number) => ({ x: corner.x + (oxygen.x - corner.x) * distance / length, y: corner.y + (oxygen.y - corner.y) * distance / length });
    const window = new MountedWindow();
    try {
      await window.mount(document, "tool.select", { zoom, zoomAbout: along(4) });
      const sequence: string[] = [];
      // From the carbon to well inside the label's box, every 0.2 page units (0.2 to 0.6 screen pixels).
      for (let distance = 0; distance <= 8; distance += 0.2) {
        const at = along(distance);
        await window.hover(at);
        const lit = window.readHover();
        const { press } = await window.press(at);
        expect(press, `what a press at ${distance.toFixed(1)} takes`).toBe(lit);
        if (sequence.at(-1) !== lit) sequence.push(lit);
      }
      expect(sequence.join(", ")).toMatch(/^atom m1:a2, bond m1:b2(, atom m1:a3)+$/);
    } finally {
      await window.unmount();
    }
  }, 120_000);
});

describe("the eraser", () => {
  /** Two OCH3 labels on one spot, each on a bond of its own: `near` is painted over `far`, and listed first. */
  function stackedLabels(): ChemDraftDocument {
    const atoms = [
      { id: "near", element: "OCH3", x: 300, y: 300, formalCharge: 0, labelLiteral: true }, { id: "c1", element: "C", x: 344, y: 300, formalCharge: 0 },
      { id: "far", element: "OCH3", x: 300, y: 300, formalCharge: 0, labelLiteral: true }, { id: "c2", element: "C", x: 344, y: 300, formalCharge: 0 }
    ];
    const bonds = [
      { id: "b1", fromAtomId: "near", toAtomId: "c1", order: "single", display: { depthWeight: 1 } },
      { id: "b2", fromAtomId: "far", toAtomId: "c2", order: "single", display: { depthWeight: 0 } }
    ];
    const object = { id: "m1", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structureFormat: "smiles",
      structure: "COCO", superatoms: [], rGroups: [], atoms, bonds } as unknown as MoleculeObject;
    const empty = createPhase4Document("stacked");
    return selectDocumentObjects(applyPatches(empty, [{ op: "addObject", pageId: empty.pages[0]!.id, object }]), empty.pages[0]!.id, []);
  }

  it("takes the label that is painted on top where two stack on one spot", async () => {
    const drawing = stackedLabels();
    const boxes = nativeAtomLabelPressBoxes(moleculeOf(drawing));
    const letter = boxes.labels.find(label => label.atomId === "far")!.letters.at(-1)!;
    const point = { x: letter.x + letter.width / 2, y: letter.y + letter.height / 2 };
    await withWindow(drawing, "tool.eraser", async window => {
      await window.hover(point);
      expect(window.readHover()).toBe("atom m1:near");
      await window.click(point);
      const left = moleculeOf(window.document()).atoms.map(atom => atom.id);
      expect(left).not.toContain("near");
      expect(left).toContain("far");
    });
  }, 30_000);

  it("reaches a foreground label over a hidden-drawing 3D model, as the highlight says", async () => {
    const hidden = storedModel("caffeine");
    const empty = createEmptyDocument({ now: "2026-12-29T08:00:00.000Z", pageId: "page_1" });
    const model = storedModel3dOnPage(storedModel3dPage([hidden]))!.models.get(hidden)!.bounds;
    // Well inside the model's drawn bounds, so the model covers the point.
    const bounds = { x: model.x + model.width / 2 - 20, y: model.y + model.height / 2 };
    const label: MoleculeObject = {
      id: "m2", type: "molecule", x: 0, y: 0, width: 1, height: 1, rotation: 0, style: {}, structureFormat: "smiles", structure: "CCOC",
      superatoms: [], rGroups: [],
      atoms: [{ id: "o", element: "OCH3", x: bounds.x, y: bounds.y, formalCharge: 0, labelLiteral: true }, { id: "c", element: "C", x: bounds.x - 44, y: bounds.y, formalCharge: 0 }],
      bonds: [{ id: "b1", fromAtomId: "o", toAtomId: "c", order: "single" }]
    } as unknown as MoleculeObject;
    const drawing: ChemDraftDocument = { ...empty, pages: [storedModel3dPage([hidden, label])], selection: { pageId: "page_1", objectIds: [] } };
    // The model's drawn bounds hold the label; the pointer is on its outer letter, beyond the atom's circle.
    const boxes = nativeAtomLabelPressBoxes(label).labels.find(candidate => candidate.atomId === "o")!;
    const letter = boxes.letters.at(-1)!;
    const point = { x: letter.x + letter.width / 2, y: letter.y + letter.height / 2 };
    await withWindow(drawing, "tool.eraser", async window => {
      await window.hover(point);
      expect(window.readHover()).toBe("atom m2:o");
      await window.click(point);
      expect(moleculeOf(window.document(), "m2").atoms.map(atom => atom.id)).not.toContain("o");
    });
  }, 30_000);

  it.each(["tool.eraser", "tool.select"])("%s: blank paper beside a bond a label now covers takes nothing", async tool => {
    // The C of the first atom becomes CH3, whose letters cover the bond's start: (289.5, 293.5) is 6.5 px from what shows of
    // it, inside its reach but on no ink and under no catcher.
    const original = exposedBond.build();
    const edited = commitNativeAtomLabelTarget(original, { kind: "atom", objectId: "m1", atomId: "a1", distanceToPointer: 0 }, "CH3").document;
    await withWindow(edited, tool, async window => {
      await window.hover({ x: 289.5, y: 293.5 });
      expect(window.readHover()).toBe("none");
      await window.click({ x: 289.5, y: 293.5 });
      expect(moleculeOf(window.document()).bonds.map(each => each.id)).toEqual(moleculeOf(edited).bonds.map(each => each.id));
      expect(window.snapshot().selectedNativeMoleculePart).toBeUndefined();
    });
  }, 30_000);
});

describe("the drawing tools on blank paper beside a bond a label now covers", () => {
  // The selection tools' rule (`withBlankPaperBondRule`): (289.5, 293.5) is 6.5 px from what shows of the bond b1 once CH3
  // covers its start, inside its reach but on no ink and under no catcher. Nothing lights there, and a click leaves the bond.
  const covered = { x: 289.5, y: 293.5 };
  it.each(["tool.bond", "tool.chain", "tool.benzene", "tool.plus", "tool.atom", "tool.mechanismArrow"])("%s lights nothing and leaves the bond", async tool => {
    const edited = commitNativeAtomLabelTarget(exposedBond.build(), { kind: "atom", objectId: "m1", atomId: "a1", distanceToPointer: 0 }, "CH3").document;
    await withWindow(edited, tool, async window => {
      await window.hover(covered);
      expect(window.readHover()).toBe("none");
      await window.click(covered);
      const before = moleculeOf(edited), after = moleculeOf(window.document());
      expect(after.bonds.find(bond => bond.id === "b1")).toEqual(before.bonds.find(bond => bond.id === "b1"));
      expect(after.bonds.map(bond => bond.id)).toEqual(before.bonds.map(bond => bond.id));
      expect(after.atoms.map(atom => atom.id)).toEqual(before.atoms.map(atom => atom.id));
    });
  }, 30_000);
});

describe("a Shift press on a transform handle over the point a label now covers", () => {
  it("asks the resolver what hover asks, so it takes no bond where hover lights nothing", async () => {
    const edited = commitNativeAtomLabelTarget(exposedBond.build(), { kind: "atom", objectId: "m1", atomId: "a1", distanceToPointer: 0 }, "CH3").document;
    const covered = { x: 289.5, y: 293.5 };
    await withWindow(edited, "tool.select", async window => {
      await window.hover(covered);
      expect(window.readHover()).toBe("none");
      // A selection whose frame is wider than its bounds (a small fragment), so its handles take part in the press.
      await window.click({ x: 280 + 2 * 17.3205 + 17, y: 300 });
      expect(window.snapshot().selectedNativeMoleculePart).toBeDefined();
      const selected = window.snapshot().selectedNativeMoleculePart;
      await window.withShiftHeld(async () => {
        const handle = window.container.querySelector(".object-resize-handle, .object-rotate-handle");
        expect(handle).not.toBeNull();
        counted.inputs.length = 0;
        await window.pointer("pointerdown", covered, handle!, { shiftKey: true });
        const asked = counted.inputs.filter(input => input.point.x === covered.x && input.point.y === covered.y);
        expect(asked.length).toBeGreaterThan(0);
        for (const input of asked) {
          expect(input.surface, "the press names the element under the pointer, as hover does").toBe(handle);
          expect(input.result).toEqual({ kind: "blank" });
        }
        await window.pointer("pointerup", covered, handle!, { shiftKey: true });
      });
      expect(window.snapshot().selectedNativeMoleculePart).toEqual(selected);
      expect(moleculeOf(window.document()).bonds.map(each => each.id)).toEqual(moleculeOf(edited).bonds.map(each => each.id));
    });
  }, 30_000);
});

describe("the painted stub of a short bond between a bare corner and a large label", () => {
  // C-C-O-C at label font size 20: of the bond a2-a3 only a 6.6 px stub from the bare carbon a2 (298.2, 300) is painted, and
  // the carbon's round target reaches over all of it.
  const stubMiddle = { x: 301.08, y: 298.34 };

  it.each(["tool.eraser", "tool.select"])("%s: the middle of the painted stub is the bond's, the label's box its atom's, blank paper off the stroke nothing", async tool => {
    await withWindow(largeLabelStub.build(), tool, async window => {
      await window.hover(stubMiddle);
      expect(window.readHover()).toBe("bond m1:b2");
      await window.hover({ x: 298.8, y: 299.6 });
      expect(window.readHover()).toBe("atom m1:a2");
      await window.hover({ x: 307, y: 286 });
      expect(window.readHover()).toBe("atom m1:a3");
      await window.hover({ x: 307.08, y: 308.73 });
      expect(window.readHover()).toBe("none");
      // What lights is what the press acts on.
      await window.hover(stubMiddle);
      await window.click(stubMiddle);
      if (tool === "tool.eraser") {
        expect(moleculeOf(window.document()).bonds.map(each => each.id)).not.toContain("b2");
        expect(moleculeOf(window.document()).atoms).toHaveLength(4);
      } else {
        expect(window.snapshot().selectedNativeMoleculePart).toMatchObject({ kind: "bond", bondId: "b2" });
      }
    });
  }, 30_000);
});

describe("a press on a label's letters, which reach the bare page and are handed on to their molecule", () => {
  it.each(["tool.select", "tool.lasso"])("%s: converts the pointer once and resolves it once", async tool => {
    const drawing = subscriptLabels.build();
    await withWindow(drawing, tool, async window => {
      const point = outerLetters(drawing);
      await window.hover(point);
      counted.conversions = 0;
      counted.resolutions = 0;
      await window.pointer("pointerdown", point, window.elementAt(point));
      expect(window.page().contains(window.elementAt(point)) || window.elementAt(point) === window.page()).toBe(true);
      expect(counted.resolutions).toBe(1);
      expect(counted.conversions).toBe(1);
      await window.pointer("pointerup", point, window.page());
    });
  }, 30_000);
});

describe("what is added to the drawing is in the picture the window asks about afterwards", () => {
  it("a text inserted over the atom the pointer rests on takes the pointer: the atom is no longer lit", async () => {
    const covered = objectOverMolecule.build();
    const page = covered.pages[0]!;
    const bare: ChemDraftDocument = { ...covered, pages: [{ ...page, objects: page.objects.filter(object => object.type === "molecule") }, ...covered.pages.slice(1)] };
    const atom = moleculeOf(covered).atoms[1]!;
    await withWindow(bare, "tool.select", async window => {
      await window.hover(atom);
      expect(window.readHover()).toBe(`atom m1:${atom.id}`);
      await commit(covered, "Insert text");
      // The window asked what is under the pointer once the text was on screen: the text, not the atom behind it.
      expect(window.readHover()).toBe("none");
      expect(window.unnamedAdded).toEqual([]);
    });
  }, 30_000);
});

describe("the charge tools: a press charges the atom it lit, and no other", () => {
  // The large-label-stub drawing, C-C-O-C with the O at label font size 20: 304.89, 290.88 is 2.6 px from the stub of b2 and
  // outside every atom's circle, so nothing lights there, yet it is inside the oxygen's association radius, where a loose mark
  // joins the oxygen on commit and charges it.
  const drop = { x: 304.89, y: 290.88 };
  const charges = (document: ChemDraftDocument) => moleculeOf(document).atoms.map(atom => `${atom.id}:${atom.formalCharge ?? 0}`);
  const marks = (document: ChemDraftDocument) => document.pages[0]!.objects.filter(object => object.type === "electron-mark");

  it.each(["tool.plus", "tool.minus", "tool.radical", "tool.lonePair"])("%s: lights nothing there and places a mark that charges no atom", async tool => {
    await withWindow(largeLabelStub.build(), tool, async window => {
      const before = charges(window.document());
      await window.hover(drop);
      expect(window.readHover()).toBe("none");
      await window.pressNoRestore(drop);
      expect(marks(window.document())).toHaveLength(1);
      expect(charges(window.document())).toEqual(before);
      const [atom] = moleculeOf(window.document()).atoms.filter(candidate => candidate.id === "a3");
      expect(atom!.formalCharge ?? 0).toBe(0);
      expect(atom!.markCharge ?? 0).toBe(0);
      expect(atom!.markRadicals ?? 0).toBe(0);
    });
  }, 30_000);

  it("charges only a lit atom, at any distance and angle from an atom of an ordinary drawing", async () => {
    const document = benzeneChain.build();
    await withWindow(document, "tool.plus", async window => {
      for (const atom of moleculeOf(document).atoms.slice(0, 3)) {
        for (const distance of [0, 6, 10, 14, 18, 22, 26]) {
          for (let angle = 0; angle < 360; angle += 60) {
            const at = { x: atom.x + distance * Math.cos(angle * Math.PI / 180), y: atom.y + distance * Math.sin(angle * Math.PI / 180) };
            const before = charges(window.document());
            await window.hover(at);
            const lit = window.readHover();
            await window.pressNoRestore(at);
            const changed = charges(window.document()).flatMap((charge, index) => charge !== before[index] ? [`atom m1:${moleculeOf(window.document()).atoms[index]!.id}`] : []);
            expect(changed, `${at.x.toFixed(2)}, ${at.y.toFixed(2)} lit ${lit}`).toEqual(changed.length ? [lit] : []);
            await window.restore();
          }
        }
      }
    });
  }, 120_000);
});

describe("the ring tools, where a text now covers the pointer over a bond a label covers", () => {
  // exposed-bond with a1 relabelled CH3, so (289.5, 293.5) is on blank paper beside b1 (nothing of it lights), and a text "Tx"
  // painted over it: the text owns the pointer and the ring must not fuse onto b1.
  const point = { x: 289.5, y: 293.5 };
  const drawing = (withText: boolean) => {
    const relabelled = commitNativeAtomLabelTarget(exposedBond.build(), { kind: "atom", objectId: "m1", atomId: "a1", distanceToPointer: 0 }, "CH3").document;
    return withText ? selectDocumentObjects(insertNativeTextObject(relabelled, { x: 287, y: 287 }, "Tx"), relabelled.pages[0]!.id, []) : relabelled;
  };

  it.each(["tool.benzene", "tool.cyclohexane"])("%s lights nothing and fuses nothing onto b1 (text in front)", async tool => {
    await withWindow(drawing(true), tool, async window => {
      await window.hover(point);
      expect(window.readHover()).toBe("none");
      await window.click(point);
      const molecule = moleculeOf(window.document());
      expect(molecule.bonds.map(bond => bond.id)).toEqual(["b1", "b2", "b3"]);
      expect(molecule.atoms.map(atom => atom.id)).toEqual(["a1", "a2", "a3", "a4"]);
    });
  }, 30_000);

  it("the same press without the text is the blank-paper press of the hover: nothing fused", async () => {
    await withWindow(drawing(false), "tool.benzene", async window => {
      await window.hover(point);
      expect(window.readHover()).toBe("none");
      await window.click(point);
      expect(moleculeOf(window.document()).bonds.map(bond => bond.id)).toEqual(["b1", "b2", "b3"]);
    });
  }, 30_000);
});

describe("the drawing tools along a short stub at 300%", () => {
  // The Select test above, for the tools that draw: from the bare carbon out along its short bond to the large OH, the carbon
  // comes first, then the bond; where the stub's ink is, the bare carbon at the far end is never what lights or what a press takes.
  const drawing = () => {
    const base = shortLabelBond.build();
    const styled: ChemDraftDocument = { ...base, pages: [{ ...base.pages[0]!, objects: base.pages[0]!.objects.map(object => object.type !== "molecule" ? object
      : { ...object, style: { ...object.style, atomLabelFontSizePx: 20, atomLabelBackgroundColor: "#ffff00" } }) }] };
    return commitNativeAtomLabelTarget(styled, { kind: "atom", objectId: "m1", atomId: "a3", distanceToPointer: 0 }, "OH").document;
  };

  it.each(["tool.bond", "tool.benzene", "tool.atom"])("%s lights and takes the carbon, then the bond along its stub", async tool => {
    const document = drawing();
    const [, corner, oxygen] = moleculeOf(document).atoms as [unknown, Point, Point];
    const length = Math.hypot(oxygen.x - corner.x, oxygen.y - corner.y);
    const along = (distance: number) => ({ x: corner.x + (oxygen.x - corner.x) * distance / length, y: corner.y + (oxygen.y - corner.y) * distance / length });
    const window = new MountedWindow();
    try {
      await window.mount(document, tool, { zoom: 3, zoomAbout: along(4) });
      const sequence: string[] = [];
      for (let distance = 0; distance <= 8; distance += 0.2) {
        const at = along(distance);
        await window.hover(at);
        const lit = window.readHover();
        const { press } = await window.press(at);
        // What lit is what was acted on. A tool that acts on atoms only, or on a bond that is already as it asks (the Bond tool's
        // single bond, the Atom tool on a bond), leaves the document as it is on a lit bond; it never takes an atom there.
        if (lit !== "none") {
          const takes = lit.startsWith("bond") && tool !== "tool.benzene" ? [lit, "none"] : [lit];
          expect(takes, `what a press at ${distance.toFixed(1)} takes, lit ${lit}`).toContain(press);
        }
        if (sequence.at(-1) !== lit) sequence.push(lit);
      }
      // In the label's box, inside the corner's circle too, the drawing tools keep the circle first (`nativeLabelPressTarget`).
      expect(sequence.join(", ")).toMatch(/^atom m1:a2, bond m1:b2(, atom m1:a[23])+$/);
    } finally {
      await window.unmount();
    }
  }, 120_000);
});

describe("the drawing tools when the drawing changes under a resting pointer", () => {
  // (289.5, 293.5) lights b1 of the exposed bond; relabelling a1 to CH3 covers most of b1, and the same lookup now lights nothing.
  const point = { x: 289.5, y: 293.5 };
  const tools = ["tool.bond", "tool.chain", "tool.benzene", "tool.plus", "tool.atom", "tool.mechanismArrow"];

  /** What a window mounted on `document` lights at the pointer's place: a fresh lookup, with nothing kept. */
  async function freshHover(document: ChemDraftDocument, tool: string) {
    let lit = "";
    await withWindow(document, tool, async window => { await window.hover(point); lit = window.readHover(); });
    return lit;
  }

  it.each(tools)("%s: the edit, its undo and its redo each light what a fresh lookup gives at the resting pointer", async tool => {
    const plain = exposedBond.build();
    const relabelled = commitNativeAtomLabelTarget(plain, { kind: "atom", objectId: "m1", atomId: "a1", distanceToPointer: 0 }, "CH3").document;
    const [beforeEdit, afterEdit] = [await freshHover(plain, tool), await freshHover(relabelled, tool)];
    // The edit must move what lights here, or the check below says nothing.
    expect(afterEdit).not.toBe(beforeEdit);
    await withWindow(plain, tool, async window => {
      await window.hover(point);
      expect(window.readHover()).toBe(beforeEdit);
      await commit(relabelled, "Edit Label");
      expect(window.readHover(), "after the edit").toBe(afterEdit);
      await window.command("edit.undo");
      expect(window.readHover(), "after undo").toBe(beforeEdit);
      await window.command("edit.redo");
      expect(window.readHover(), "after redo").toBe(afterEdit);
    });
  }, 30_000);

  it.each(tools)("%s: a click after the edit leaves b1 alone where nothing lights", async tool => {
    const relabelled = commitNativeAtomLabelTarget(exposedBond.build(), { kind: "atom", objectId: "m1", atomId: "a1", distanceToPointer: 0 }, "CH3").document;
    await withWindow(exposedBond.build(), tool, async window => {
      await window.hover(point);
      await commit(relabelled, "Edit Label");
      expect(window.readHover()).toBe("none");
      await window.click(point);
      expect(moleculeOf(window.document()).bonds.find(bond => bond.id === "b1")).toEqual(moleculeOf(relabelled).bonds.find(bond => bond.id === "b1"));
    });
  }, 30_000);
});
