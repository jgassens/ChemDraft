// A bond drag asks on every pointer move whether a 3D model covers each atom it could join. On a page without models
// that answer is no before any label lookup; with a model, the label under the pointer is looked up once per move,
// however many atoms are in reach. The atoms joined stay the same.
import { describe, expect, it, vi } from "vitest";
import { applyPatches, type DocumentObject, type MoleculeObject } from "@chemdraft/chem-core";
import { layoutStoredModel3d, shownStoredModel3d } from "@chemdraft/layout-engine";
import { storedModel3dMolecule } from "@chemdraft/layout-engine/testing";
import { storedModelAtPoint } from "@chemdraft/document-workflow-core";
import {
  applySingleBondToolAtPoint, createPhase4Document, nativeSingleBondPlacementDrag, previewNativeMoleculeFreeformBondGrowth
} from "./documentWorkflow";

// The cover checks ask for the label with no filter; the label-end lookup filters out atoms on the source.
const calls = vi.hoisted(() => ({ unfiltered: 0 }));
vi.mock("@chemdraft/layout-engine", async original => {
  const actual = await original<typeof import("@chemdraft/layout-engine")>();
  return {
    ...actual,
    atomLabelAtPoint: ((...args: Parameters<typeof actual.atomLabelAtPoint>) => {
      if (args[2] === undefined) calls.unfiltered++;
      return actual.atomLabelAtPoint(...args);
    }) as typeof actual.atomLabelAtPoint
  };
});

const SLACK = 4;
const model = storedModel3dMolecule("caffeine", { id: "model", settings: { hydrogens: "none" } });
const balls = layoutStoredModel3d(model, shownStoredModel3d(model)!)!.atoms;
const source = { x: balls[0]!.x + 4, y: balls[0]!.y + 70 };

function molecule(id: string, points: readonly { x: number; y: number }[], element = "C"): MoleculeObject {
  return {
    id, type: "molecule", x: 0, y: 0, width: 0, height: 0, rotation: 0, style: {}, structureFormat: "molfile-v2000",
    structure: "", superatoms: [], rGroups: [], bonds: [],
    atoms: points.map((point, index) => ({ id: `${id}_a${index}`, element, formalCharge: 0, x: point.x, y: point.y }))
  };
}

// Many atoms near the source: three under the model's first balls, the rest on paper the model leaves bare.
const grid = Array.from({ length: 9 }, (_, i) => Array.from({ length: 9 }, (_, j) =>
  ({ x: source.x - 80 + 20 * i, y: source.y - 80 + 20 * j }))).flat()
  .filter(point => Math.hypot(point.x - source.x, point.y - source.y) > 30 &&
    !storedModelAtPoint([model], point, SLACK + 12));
const covered = balls.slice(0, 3).map(({ x, y }) => ({ x, y }));
const others = molecule("others", [...covered, ...grid]);
const drawn = molecule("drawn", [source, { x: source.x + 22, y: source.y + 10 }]);
// The model is in front of the atoms it covers.
const withModel: DocumentObject[] = [drawn, others, model];
const withoutModel: DocumentObject[] = [drawn, others];
/** `nativeLabelAt` asks each molecule it can press once: one lookup on a page. */
const perLookup = (objects: readonly DocumentObject[]) =>
  objects.filter(object => object.type === "molecule" && object.id !== "model").length;

function drag(objects: readonly DocumentObject[], point: { x: number; y: number }) {
  let coveredEnd = false;
  calls.unfiltered = 0;
  const preview = previewNativeMoleculeFreeformBondGrowth(drawn, "drawn_a0", point, 2000, 2000,
    { modelSlack: SLACK, onModelCovers: () => { coveredEnd = true; } }, objects);
  return { preview, coveredEnd, lookups: calls.unfiltered / perLookup(objects) };
}

const isCovered = (atom: { x: number; y: number }) => (storedModelAtPoint(withModel, atom, SLACK)?.layerIndex ?? -1) > 1;
// Pointer moves across the atoms in reach, on and between them.
const moves = [...others.atoms.map(({ x, y }) => ({ x, y })), ...grid.map(({ x, y }) => ({ x: x + 9, y: y + 7 }))];

describe("a bond drag's cover checks", () => {
  it("set up many atoms in reach, some under the model", () => {
    expect(covered.every(isCovered)).toBe(true);
    expect(grid.length).toBeGreaterThan(20);
    expect(grid.some(isCovered)).toBe(false);
  });

  it("look up no label on a page without models, and join the atom under the pointer", () => {
    for (const point of moves) {
      const { preview, coveredEnd, lookups } = drag(withoutModel, point);
      expect(lookups).toBe(0);
      expect(coveredEnd).toBe(false);
      const on = others.atoms.find(atom => atom.x === point.x && atom.y === point.y);
      if (on) expect(preview?.otherMoleculeTarget).toEqual({ moleculeId: "others", atomId: on.id });
    }
  });

  it("look up the label under the pointer at most once per move with a model, and never join a covered atom", () => {
    let lookedUp = 0;
    for (const point of moves) {
      const { preview, coveredEnd, lookups } = drag(withModel, point);
      expect(lookups).toBeLessThanOrEqual(1);
      lookedUp += lookups;
      const on = others.atoms.find(atom => atom.x === point.x && atom.y === point.y);
      const target = preview?.otherMoleculeTarget;
      if (target) expect(isCovered(others.atoms.find(atom => atom.id === target.atomId)!)).toBe(false);
      if (on && isCovered(on)) {
        expect(coveredEnd).toBe(true);
        expect(preview).toBeUndefined();
      } else if (on) {
        expect(target).toEqual({ moleculeId: "others", atomId: on.id });
      }
    }
    // Many atoms in reach are farther than a hit radius from the pointer, so the label is needed on most moves.
    expect(lookedUp).toBeGreaterThan(moves.length / 2);
  });

  it("hold for a bond begun on empty page", () => {
    const empty = createPhase4Document("lookups"), pageId = empty.pages[0]!.id;
    const page = (objects: readonly DocumentObject[]) =>
      applyPatches(empty, objects.filter(object => object.id !== "drawn").map(object => ({ op: "addObject" as const, pageId, object })));
    for (const objects of [withoutModel, withModel]) {
      const start = page(objects);
      const pressed = applySingleBondToolAtPoint(start, source);
      const pressedId = pressed.pages[0]!.objects.at(-1)!.id;
      for (const point of others.atoms) {
        let coveredEnd = false;
        calls.unfiltered = 0;
        const placed = nativeSingleBondPlacementDrag(pressed, pressedId, source, point, false,
          { startDocument: start, modelSlack: SLACK, onModelCovers: () => { coveredEnd = true; } });
        if (objects === withoutModel) expect(calls.unfiltered).toBe(0);
        // At most one lookup on the start page (one molecule to press); a covered end asks the pressed page (two) once.
        else expect(calls.unfiltered).toBeLessThanOrEqual(isCovered(point) ? 1 + 2 : 1);
        if (objects === withModel && isCovered(point)) expect(coveredEnd).toBe(true);
        else expect(placed.target).toEqual({ moleculeId: "others", atomId: point.id });
      }
    }
  });
});
