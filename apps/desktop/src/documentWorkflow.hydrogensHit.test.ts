// A point on the H of a ring NH, which `hydrogenSideAnchor` draws beside, below or above its N and so outside the N's 8 px
// hit circle, picks the N for every reader of the pointer lookup (`findNativeMoleculeDeleteHit`): hover, selection, the eraser,
// the text tool, marks and keys through `nativeMoleculeCanvasHoverTarget`, and the drawing tools through
// `nativeLabelPressTarget`, which keeps its answers now that the lookup finds an atom beyond the circle's radius for the H as it
// does for a sign. The ring tools' own lookup (`nativeMoleculeTemplateHoverTarget`) is geometric and reads no label, so it does
// not name the atom there, as before; the press then reaches the N through its letters. The boxes are measured in the label
// font the canvas paints (`nativeMoleculeAsPainted`), as the sign's are, and follow a stored rotation.

import { beforeAll, describe, expect, it } from "vitest";
import { SketchStylePreset, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { depictSmiles2D, ensureOclResources } from "@chemdraft/ocl-adapter";
import { STORED_MODEL_HIT_SCREEN_PX } from "@chemdraft/document-workflow-core";
import {
  atomLabelRunAdvance, atomLabelRunClipShapes, nativeAtomHitRadiusPx, planMoleculeAtomLabels, transformPointForObject,
  type AtomLabelLayoutRun, type AtomLabelPlan
} from "@chemdraft/layout-engine";
import { canvasFontFallback } from "./canvasHandwritingFont";
import {
  createPhase4Document, findNativeMoleculeDeleteHit, insertSmilesMolecule, nativeLabelPressTarget, nativeTemplateAimPoint,
  normalizeCommittedDocument, rotateDocumentObjectsAroundPoint
} from "./documentWorkflow";
import { nativeMoleculeCanvasHoverTarget, nativeMoleculeTemplateHoverTarget } from "./interaction/hitTest";

beforeAll(async () => { await ensureOclResources(); });

type Point = { x: number; y: number };
type Place = "after" | "left" | "below" | "above";
const smiles = "c1cc[nH]c1";

const molecule = (document: ChemDraftDocument): MoleculeObject =>
  document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
const nitrogenPlan = (object: MoleculeObject): AtomLabelPlan => planMoleculeAtomLabels(object).find(({ atom }) => atom.element === "N")!;
const placeOf = (plan: AtomLabelPlan): Place | undefined => plan.labelAnchor === undefined ? undefined : plan.labelAnchor.hydrogens ?? "after";
const gap = (left: Point, right: Point) => Math.hypot(left.x - right.x, left.y - right.y);

/** The page point in the middle of the ink of the plan's H, glyph by glyph (before any stored rotation). */
function middleOfH(plan: AtomLabelPlan): Point {
  const found: Point[] = [];
  for (const run of plan.layout.runs) {
    if (run.script !== "normal") continue;
    const advance = atomLabelRunAdvance(run, plan.drawingStyle);
    let x = run.textAnchor === "middle" ? run.x - advance / 2 : run.textAnchor === "end" ? run.x - advance : run.x;
    for (const text of run.text) {
      const glyph: AtomLabelLayoutRun = { ...run, text, x, textAnchor: "start" };
      x += atomLabelRunAdvance(glyph, plan.drawingStyle);
      if (text !== "H") continue;
      const [{ box }] = atomLabelRunClipShapes([glyph], plan.drawingStyle)!;
      found.push({ x: plan.anchor.x + box.x + box.width / 2, y: plan.anchor.y + box.y + box.height / 2 });
    }
  }
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** The pasted pyrrole at (300, 300), turned about its middle by `degrees`. */
function pyrrole(degrees: number, style: Record<string, unknown> = {}): ChemDraftDocument {
  let document = normalizeCommittedDocument(insertSmilesMolecule(createPhase4Document("Moved H"), { x: 300, y: 300 }, depictSmiles2D(smiles), smiles));
  if (degrees) document = normalizeCommittedDocument(rotateDocumentObjectsAroundPoint(document, [molecule(document).id], { x: 300, y: 300 }, degrees));
  if (Object.keys(style).length === 0) return document;
  const object = molecule(document);
  return { ...document, pages: [{ ...document.pages[0]!, objects: [{ ...object, style: { ...object.style, ...style } }] }, ...document.pages.slice(1)] };
}

/** The first turn, in steps of 15 degrees, that puts the pyrrole's H at each place. */
const turnFor = new Map<Place, number>();
for (const degrees of Array.from({ length: 24 }, (_, index) => index * 15)) {
  const place = placeOf(nitrogenPlan(molecule(pyrrole(degrees))));
  if (place && !turnFor.has(place)) turnFor.set(place, degrees);
}
const places = ["after", "left", "below", "above"] as const;

describe.each(places)("with the H of a pasted pyrrole %s its N", place => {
  const document = () => pyrrole(turnFor.get(place)!);

  it("is the N's for the pointer lookup, at the pointer's distance to the N", () => {
    const object = molecule(document());
    const plan = nitrogenPlan(object);
    const h = middleOfH(plan);
    expect(placeOf(plan)).toBe(place);
    expect(gap(h, plan.atom)).toBeGreaterThan(nativeAtomHitRadiusPx);
    // Out of every other atom's circle as well: only a box of the H's own can pick the N here.
    for (const atom of object.atoms) if (atom.id !== plan.atom.id) expect(gap(h, atom)).toBeGreaterThan(nativeAtomHitRadiusPx);
    const hit = findNativeMoleculeDeleteHit(object, h);
    expect(hit).toMatchObject({ kind: "atom", atomId: plan.atom.id });
    expect(hit!.distanceToPointer).toBeCloseTo(gap(h, plan.atom), 9);
    expect(nativeMoleculeCanvasHoverTarget(document(), h)).toMatchObject({ objectId: object.id, kind: "atom", atomId: plan.atom.id });
  });

  it("is not the atom's anywhere beside the H or the letters, and no bond's middle is the N's", () => {
    const object = molecule(document());
    const plan = nitrogenPlan(object);
    const h = middleOfH(plan);
    // The point opposite the H, as far from the N, is on a bond or nothing, and never the N.
    const opposite = { x: 2 * plan.atom.x - h.x, y: 2 * plan.atom.y - h.y };
    expect(findNativeMoleculeDeleteHit(object, opposite)).not.toMatchObject({ kind: "atom", atomId: plan.atom.id });
    for (const bond of object.bonds) {
      const [from, to] = [bond.fromAtomId, bond.toAtomId].map((id) => object.atoms.find((atom) => atom.id === id)!);
      const middle = { x: (from!.x + to!.x) / 2, y: (from!.y + to!.y) / 2 };
      expect(findNativeMoleculeDeleteHit(object, middle), bond.id).toMatchObject({ kind: "bond", bondId: bond.id });
    }
  });

  it("stays the drawing tools' atom through `nativeLabelPressTarget`, with the lookup's atom beyond the circle or with none", () => {
    const current = document();
    const object = molecule(current);
    const plan = nitrogenPlan(object);
    const h = middleOfH(plan);
    const wanted = { objectId: object.id, kind: "atom", atomId: plan.atom.id };
    const found = nativeMoleculeCanvasHoverTarget(current, h);
    expect(found!.kind === "atom" && found!.distanceToPointer > nativeAtomHitRadiusPx).toBe(true);
    // The lookup names the atom beyond its circle (the sign's case), which the press reads as it does an atom at the letters ...
    expect(nativeLabelPressTarget(current.pages[0], h, found, STORED_MODEL_HIT_SCREEN_PX)).toMatchObject(wanted);
    // ... and where the lookup names nothing the letters do, as before.
    expect(nativeLabelPressTarget(current.pages[0], h, undefined, STORED_MODEL_HIT_SCREEN_PX)).toMatchObject(wanted);
  });

  it("is still read geometrically by the ring tools: no atom at the H, the N through its letters, and the ring aimed at the N", () => {
    const current = document();
    const object = molecule(current);
    const plan = nitrogenPlan(object);
    const h = middleOfH(plan);
    expect(nativeMoleculeTemplateHoverTarget(current, h)).toBeUndefined();
    const press = nativeLabelPressTarget(current.pages[0], h, undefined, STORED_MODEL_HIT_SCREEN_PX);
    expect(press).toMatchObject({ kind: "atom", atomId: plan.atom.id });
    expect(nativeTemplateAimPoint(current.pages[0], press, h)).toEqual({ x: plan.atom.x, y: plan.atom.y });
  });
});

describe("the boxes are measured as the canvas paints, and follow the molecule", () => {
  it("reads a handwriting label in its sans fallback, as the canvas paints it until the bundled face has loaded", () => {
    const style = { atomLabelFontFamily: SketchStylePreset.drawing.atomLabelFontFamily };
    expect(canvasFontFallback(style).atomLabelFontFamily).not.toBe(style.atomLabelFontFamily);
    let checked = 0;
    for (const degrees of Array.from({ length: 24 }, (_, index) => index * 15)) {
      const current = pyrrole(degrees, style);
      const object = molecule(current);
      // The plan of the molecule as painted (`nativeMoleculeAsPainted`): the sans fallback.
      const painted = canvasFontFallback(object);
      const plan = nitrogenPlan(painted);
      if (placeOf(plan) === undefined) continue;
      const h = middleOfH(plan);
      if (gap(h, plan.atom) <= nativeAtomHitRadiusPx) continue;
      expect(findNativeMoleculeDeleteHit(object, h), `turned ${degrees}`).toMatchObject({ kind: "atom", atomId: plan.atom.id });
      checked++;
    }
    expect(checked).toBeGreaterThan(8);
  });

  it("follows a stored rotation of the molecule", () => {
    const object: MoleculeObject = { ...molecule(pyrrole(turnFor.get("below")!)), rotation: 50 };
    const plan = nitrogenPlan(object);
    const local = middleOfH(plan);
    const current = pyrrole(turnFor.get("below")!);
    const rotated: ChemDraftDocument = { ...current, pages: [{ ...current.pages[0]!, objects: [object] }, ...current.pages.slice(1)] };
    const page = transformPointForObject(object, local);
    expect(gap(page, local)).toBeGreaterThan(nativeAtomHitRadiusPx);
    expect(nativeMoleculeCanvasHoverTarget(rotated, page)).toMatchObject({ kind: "atom", atomId: plan.atom.id });
    // Where the H stands unrotated is no longer the N's.
    expect(nativeMoleculeCanvasHoverTarget(rotated, local)).not.toMatchObject({ kind: "atom", atomId: plan.atom.id });
  });

  it("leaves a bond to the bond when the N's label stands away from it: the eraser's lookup at the middle of the C-C bond gives the bond", () => {
    // A 22 px regular piperidinium hexagon turned 30 degrees about its N, the N's label put 8 px right and 38 px down (`labelOffset`).
    const side = 22;
    const radius = side / 2 / Math.sin(Math.PI / 6);
    const turn = 30 * Math.PI / 180;
    const atoms = Array.from({ length: 6 }, (_, index) => {
      const angle = 2 * Math.PI * index / 6;
      const [x, y] = [radius * Math.sin(angle), radius - radius * Math.cos(angle)];
      return { id: index === 0 ? "n" : `c${index}`, element: index === 0 ? "N" : "C", formalCharge: index === 0 ? 1 : 0,
        x: 300 + x * Math.cos(turn) - y * Math.sin(turn), y: 300 + x * Math.sin(turn) + y * Math.cos(turn),
        ...(index === 0 ? { labelOffset: { x: 8, y: 38 } } : {}) };
    });
    const object: MoleculeObject = { id: "m", type: "molecule", x: 0, y: 0, width: 600, height: 600, rotation: 0, structureFormat: "smiles",
      structure: "", superatoms: [], rGroups: [], style: {}, atoms,
      bonds: atoms.map((atom, index) => ({ id: `b${index}`, fromAtomId: atom.id, toAtomId: atoms[(index + 1) % 6]!.id, order: "single" as const })) };
    const plan = nitrogenPlan(object);
    // The label stands off its atom, so it keeps the file's place: no H moves below the element.
    expect(plan.labelAnchor?.hydrogens).toBeUndefined();
    expect(gap(plan.anchor, plan.atom)).toBeGreaterThan(nativeAtomHitRadiusPx);
    for (const bond of object.bonds) {
      const [from, to] = [bond.fromAtomId, bond.toAtomId].map((id) => object.atoms.find((atom) => atom.id === id)!);
      const middle = { x: (from!.x + to!.x) / 2, y: (from!.y + to!.y) / 2 };
      expect(findNativeMoleculeDeleteHit(object, middle), bond.id).toMatchObject({ kind: "bond", bondId: bond.id });
    }
  });

  it("leaves OH and NH2 as they were: no atom beyond the circle at their H", () => {
    for (const smilesOf of ["Oc1ccccc1", "Nc1ccccc1"]) {
      let document = normalizeCommittedDocument(insertSmilesMolecule(createPhase4Document("Terminal"), { x: 300, y: 300 }, depictSmiles2D(smilesOf), smilesOf));
      document = normalizeCommittedDocument(document);
      const object = molecule(document);
      const plan = planMoleculeAtomLabels(object).find(({ atom }) => atom.element === "O" || atom.element === "N")!;
      expect(plan.labelAnchor?.hydrogens).toBeUndefined();
      // Across the whole label, ink and blank: a point past the circle picks no atom, the bond or nothing.
      const [{ x, y, width, height }] = [plan.layout.bounds];
      for (let along = 0; along <= 4; along++) for (let down = 0; down <= 4; down++) {
        const point = { x: plan.anchor.x + x + width * along / 4, y: plan.anchor.y + y + height * down / 4 };
        if (object.atoms.some((atom) => gap(point, atom) <= nativeAtomHitRadiusPx)) continue;
        expect(findNativeMoleculeDeleteHit(object, point)?.kind, smilesOf).not.toBe("atom");
      }
    }
  });
});
