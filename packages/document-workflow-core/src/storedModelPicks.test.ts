// A molecule shown as its stored 3D model is picked and measured by the model the page draws: its balls, sticks and
// card, front-most first, never its hidden drawing nor the paper inside its box.

import { describe, expect, it } from "vitest";
import { withoutModel3d, type DocumentObject, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import { layoutStoredModel3d, planPageSvgRender, shownStoredModel3d, storedModel3dOnPage } from "@chemdraft/layout-engine";
import { storedModel3dMolecule as stored, storedModel3dPage } from "@chemdraft/layout-engine/testing";
import {
  hiddenDrawingModelBounds, hiddenDrawingMoleculeIds, holdsStoredModel3d, moleculeDrawingHidden, pageShowsStoredModels,
  storedModelAtPoint, storedModelHiddenMarkIds
} from "./storedModelPicks";
import { documentObjectInteractionBounds } from "./pageGrowth";

const atomsOf = (molecule: MoleculeObject) => layoutStoredModel3d(molecule, shownStoredModel3d(molecule)!)!.atoms;
const boundsOf = (molecule: MoleculeObject) => storedModel3dOnPage(storedModel3dPage([molecule]))!.models.get(molecule)!.bounds;

/** A point inside the model's box but at least `clear` units from every ball center, or undefined. */
function paperInsideBox(molecule: MoleculeObject, clear: number) {
  const bounds = boundsOf(molecule);
  const atoms = atomsOf(molecule);
  for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
    const point = { x: bounds.x + bounds.width * i / 20, y: bounds.y + bounds.height * j / 20 };
    if (atoms.every(atom => Math.hypot(atom.x - point.x, atom.y - point.y) > atom.radius + clear)) return point;
  }
  return undefined;
}

function lonePair(molecule: MoleculeObject, id = "pair"): ElectronMarkObject {
  const atom = molecule.atoms.find(a => a.id === "a3")!;
  return { id, type: "electron-mark", markKind: "lone-pair", x: atom.x + 9, y: atom.y - 6, width: 12, height: 12, rotation: 0,
    style: {}, anchor: { kind: "atom", objectId: molecule.id, atomId: "a3" } };
}

describe("a stored model's drawn shape", () => {
  it("is hit on a ball, within the slack, and not on the paper inside its box", () => {
    // Ball-and-stick with no card leaves paper between the balls.
    const molecule = stored("caffeine", { settings: { hydrogens: "none" } });
    const objects = [molecule];
    const [atom] = atomsOf(molecule);
    expect(storedModelAtPoint(objects, atom!, 0)).toEqual({ objectId: molecule.id, layerIndex: 0, hidesDrawing: true });
    // Just past the ball's edge, the slack decides.
    const past = { x: atom!.x + atom!.radius + 3, y: atom!.y };
    const paper = paperInsideBox(molecule, 6);
    expect(paper).toBeDefined();
    expect(storedModelAtPoint(objects, paper!, 0)).toBeUndefined();
    expect(storedModelAtPoint(objects, past, 4)?.objectId).toBe(molecule.id);
    // Far outside the box, never.
    expect(storedModelAtPoint(objects, { x: -500, y: -500 }, 20)).toBeUndefined();
  });

  it("is hit anywhere on its card", () => {
    const molecule = stored("caffeine", { settings: { hydrogens: "none", background: "card" } });
    const bounds = boundsOf(molecule);
    const corner = { x: bounds.x + 1, y: bounds.y + 1 };
    expect(storedModelAtPoint([molecule], corner, 0)?.objectId).toBe(molecule.id);
  });

  it("answers the front-most of two models drawn over each other", () => {
    const back = stored("caffeine", { id: "back" });
    const front = stored("caffeine", { id: "front", x: 304, y: 302 });
    const [atom] = atomsOf(front);
    expect(storedModelAtPoint([back, front], atom!, 4)?.objectId).toBe("front");
    expect(storedModelAtPoint([front, back], atom!, 4)?.objectId).toBe("back");
    expect(storedModelAtPoint([back, front], atom!, 4)?.layerIndex).toBe(1);
  });

  it("sits where the page paints it on a turned molecule", () => {
    const molecule = { ...stored("caffeine"), rotation: 90 };
    const page = storedModel3dPage([molecule]);
    const planned = planPageSvgRender(page).fragments;
    const model = JSON.stringify(planned).includes("data-model3d-style");
    expect(model).toBe(true);
    const bounds = storedModel3dOnPage(page)!.models.get(molecule)!.bounds;
    for (const atom of atomsOf(molecule)) {
      expect(atom.x).toBeGreaterThanOrEqual(bounds.x - 1e-6);
      expect(atom.x).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-6);
      expect(storedModelAtPoint([molecule], atom, 0)?.objectId).toBe(molecule.id);
    }
    // Turning the molecule moves its model: the unturned model's first ball is no longer where it was.
    const unturned = atomsOf(stored("caffeine"))[0]!;
    const turned = atomsOf(molecule)[0]!;
    expect(Math.hypot(unturned.x - turned.x, unturned.y - turned.y)).toBeGreaterThan(5);
  });

  it("in Both is hit as a model, but the drawing is not hidden", () => {
    const molecule = stored("caffeine", { show: "both" });
    const [atom] = atomsOf(molecule);
    expect(storedModelAtPoint([molecule], atom!, 4)).toEqual({ objectId: molecule.id, layerIndex: 0, hidesDrawing: false });
    expect(storedModelAtPoint([molecule], atom!, 4, true)).toBeUndefined();
    expect(moleculeDrawingHidden(molecule)).toBe(false);
    expect(hiddenDrawingModelBounds(molecule)).toBeUndefined();
  });

  it("is no model when shown in 2D, out of date or removed", () => {
    const flat = stored("caffeine", { show: "2d" });
    const plain = withoutModel3d(stored("caffeine"));
    const outdated = { ...stored("caffeine"), atoms: plain.atoms.map(atom => atom.id === "a3" ? { ...atom, element: "S" } : atom) };
    const [atom] = atomsOf(stored("caffeine"));
    for (const molecule of [flat, outdated]) {
      expect(holdsStoredModel3d(molecule)).toBe(true);
      expect(moleculeDrawingHidden(molecule)).toBe(false);
      expect(storedModelAtPoint([molecule], atom!, 8)).toBeUndefined();
    }
    expect(holdsStoredModel3d(plain)).toBe(false);
    expect(storedModelAtPoint([plain], atom!, 8)).toBeUndefined();
  });
});

describe("a drawing hidden by its model", () => {
  it("is measured by the model's bounds", () => {
    const molecule = stored("caffeine");
    expect(hiddenDrawingModelBounds(molecule)).toEqual(boundsOf(molecule));
    expect(documentObjectInteractionBounds(molecule, [molecule])).toEqual(boundsOf(molecule));
    expect(hiddenDrawingMoleculeIds([molecule, stored("caffeine", { id: "both", show: "both" })])).toEqual(new Set([molecule.id]));
  });

  it("hides the marks drawn with it, and only those", () => {
    const hidden = stored("caffeine");
    const shown = stored("caffeine", { id: "shown", show: "both", x: 700 });
    const objects: DocumentObject[] = [hidden, lonePair(hidden), shown, lonePair(shown, "shownPair")];
    expect(storedModelHiddenMarkIds(objects)).toEqual(new Set(["pair"]));
    // The same list is answered from what was found the first time.
    expect(storedModelHiddenMarkIds(objects)).toBe(storedModelHiddenMarkIds(objects));
  });

  it("costs a page without models nothing but one lookup per molecule", () => {
    const plain = withoutModel3d(stored("caffeine"));
    const objects = [plain, lonePair(plain)];
    expect(storedModelAtPoint(objects, plain.atoms[0]!, 8)).toBeUndefined();
    expect(storedModelHiddenMarkIds(objects).size).toBe(0);
    expect(hiddenDrawingMoleculeIds(objects).size).toBe(0);
  });
});

describe("the cost on a page without models", () => {
  it("is one key lookup per molecule once per object list, then nothing per pointer event", () => {
    const plain = withoutModel3d(stored("caffeine"));
    const objects = Array.from({ length: 5000 }, (_, index) => ({ ...plain, id: `m${index}`, x: plain.x + index }));
    const first = performance.now();
    expect(storedModelAtPoint(objects, { x: 10, y: 10 }, 8)).toBeUndefined();
    const listed = performance.now() - first;
    const start = performance.now();
    for (let move = 0; move < 1000; move += 1) {
      storedModelAtPoint(objects, { x: move, y: move }, 8);
      storedModelHiddenMarkIds(objects);
    }
    const moves = performance.now() - start;
    console.info(`[stored models] 5,000 molecules without models: first lookup ${listed.toFixed(2)} ms, 1,000 more ${moves.toFixed(2)} ms`);
    // Generous bounds for a busy machine; they catch a per-object walk on every event, not small differences.
    expect(listed).toBeLessThan(100);
    expect(moves).toBeLessThan(50);
  });
});

describe("whether a page shows a model", () => {
  it("is no without a shown model, and yes with one shown alone or beside its drawing", () => {
    const plain = withoutModel3d(stored("caffeine"));
    expect(pageShowsStoredModels([])).toBe(false);
    expect(pageShowsStoredModels([plain])).toBe(false);
    expect(pageShowsStoredModels([plain, stored("caffeine", { id: "alone" })])).toBe(true);
    expect(pageShowsStoredModels([plain, stored("caffeine", { id: "beside", show: "both" })])).toBe(true);
  });
});
