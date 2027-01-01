// The other molecules a held atom may be dropped on: only the one in front under the pointer counts, the snap keeps the one
// it is on within its off distance, a molecule shown in 2D only or out of date counts by its drawn atoms (its shape is made at
// the drop), and one that can't be joined says why.
import { model3dDrawingCenter, withModel3d, type DocumentObject, type MoleculeObject } from "@chemdraft/chem-core";
import { normalizeNativeMoleculeGeometry } from "@chemdraft/document-workflow-core";
import { describe, expect, it } from "vitest";
import { createPhase4Document } from "../../documentWorkflow";
import { buildModel3dRecordFromSession } from "../record";
import { model3dDrawingView } from "../view";
import { coneShape, drawn } from "./editTestKit";
import { JoinTargets } from "./joinDrag";
import type { ModelSide } from "./joinModels";
import { SNAP_ON_PX } from "./snap";

const paper = { color: "#ffffff", dark: false };
const flatTurn = { w: 1, x: 0, y: 0, z: 0 };

/** A model of the drawing, a little out of the page's plane, at 20 page units per Å. */
async function side(molecule: MoleculeObject, offset = { x: 0, y: 0 }): Promise<ModelSide> {
  const middle = model3dDrawingCenter(molecule);
  const coords = molecule.atoms.flatMap((atom, i) => [(atom.x - middle.x) / 20, (middle.y - atom.y) / 20, i % 2 ? 0.3 : -0.3]);
  return { molecule, shape: await coneShape(molecule, coords), place: { rotation: flatTurn, unitsPerAngstrom: 20, offset } };
}

async function stored(molecule: MoleculeObject, show: "3d" | "both" | "2d" = "3d"): Promise<MoleculeObject> {
  const model = await side(molecule);
  return withModel3d(molecule, { ...buildModel3dRecordFromSession({
    molecule, session: { standInAtoms: [], standInHydrogens: [] }, state: model.shape, view: model3dDrawingView(model.place)
  }), show });
}

/** `molecule` slid so that its first atom is at (x, y), under `id`. */
function placed(molecule: MoleculeObject, id: string, x: number, y: number): MoleculeObject {
  const [dx, dy] = [x - molecule.atoms[0]!.x, y - molecule.atoms[0]!.y];
  return normalizeNativeMoleculeGeometry({ ...molecule, id, atoms: molecule.atoms.map(atom => ({ ...atom, x: atom.x + dx, y: atom.y + dy })) });
}

/** A propane drawing with its first atom at (x, y). */
const propane = (id: string, x: number, y: number) => placed(drawn([["C", 0, 0], ["C", 26, 15], ["C", 52, 0]], [[1, 2], [2, 3]]), id, x, y);

const pageWith = (objects: DocumentObject[]) => ({ ...createPhase4Document().pages[0]!, objects });

async function targets(objects: DocumentObject[], heldMolecule = propane("held", 40, 40)) {
  const held = await side(heldMolecule);
  return { held, found: new JoinTargets(pageWith([held.molecule, ...objects]), held, paper, held.molecule.atoms.length) };
}

describe("JoinTargets", () => {
  it("counts the atoms of the model in front only where two models lie over each other, numbered after the held model's", async () => {
    // The back one first in the page's order, the front one over it, 4 units along.
    const back = await stored(propane("back", 300, 200));
    const front = await stored(propane("front", 304, 200));
    const { found } = await targets([back, front]);
    const atoms = found.atomsAt({ x: 304, y: 200 }, 1);
    expect(new Set(atoms.map(atom => atom.target.molecule.id))).toEqual(new Set(["front"]));
    // Each by its own index, its snap index past the held model's three atoms and both models' atoms in turn.
    expect(atoms.map(atom => atom.id)).toEqual(expect.arrayContaining(front.atoms.map(atom => atom.id)));
    for (const atom of atoms) {
      expect(found.atom(atom.snap)?.id).toBe(atom.id);
      expect(atom.snap).toBeGreaterThanOrEqual(3);
    }
    // Where only the back one has an atom under the pointer, it counts.
    expect(found.atomsAt({ x: 300 - SNAP_ON_PX + 2, y: 200 }, 1).every(atom => atom.target.molecule.id === "back")).toBe(true);
  });

  it("finds on a page of three models the one under the pointer, none in between, and keeps the one snapped to a little longer", async () => {
    const models = await Promise.all([propane("a", 300, 60), propane("b", 300, 260), propane("c", 60, 300)].map(each => stored(each)));
    const { found } = await targets(models);
    expect(found.atomsAt({ x: 300, y: 60 }, 1).every(atom => atom.target.molecule.id === "a")).toBe(true);
    expect(found.atomsAt({ x: 352, y: 260 }, 1).every(atom => atom.target.molecule.id === "b")).toBe(true);
    expect(found.atomsAt({ x: 60, y: 300 }, 1).every(atom => atom.target.molecule.id === "c")).toBe(true);
    expect(found.atomsAt({ x: 300, y: 160 }, 1)).toEqual([]);
    // Off the snap's own reach but within its off distance, the model snapped to still counts, and only that one.
    const first = found.atomsAt({ x: 300, y: 60 }, 1).find(atom => atom.index === 0)!;
    const shown = { x: first.x - SNAP_ON_PX * 1.3, y: first.y };
    const nearest = Math.min(...found.atomsAt({ x: 300, y: 60 }, 1).map(atom => Math.hypot(atom.x - shown.x, atom.y - shown.y)));
    expect(nearest).toBeGreaterThan(SNAP_ON_PX);
    expect(found.atomsAt(shown, 1)).toEqual([]);
    expect(found.atomsAt(shown, 1, first.snap).length).toBeGreaterThan(0);
    // The zoom: at twice the zoom, half as many page units are the snap's reach.
    expect(found.atomsAt({ x: first.x - SNAP_ON_PX * 0.8, y: first.y }, 0.5)).toEqual([]);
  });

  it("counts a molecule shown in 2D only by its drawn atoms where the page draws them, a target with no model yet", async () => {
    const flat = propane("flat", 300, 60);
    const shownFlat = await stored(propane("shown2d", 300, 260), "2d");
    const { held, found } = await targets([flat, shownFlat]);
    expect(found.empty).toBe(false);
    const atoms = found.atomsAt({ x: 302, y: 61 }, 1);
    expect(atoms.map(atom => [atom.id, atom.x, atom.y])).toEqual(flat.atoms.map(atom => [atom.id, atom.x, atom.y]));
    expect(atoms.every(atom => atom.target.flat !== undefined && atom.target.model === undefined)).toBe(true);
    expect(found.atomsAt({ x: 326, y: 275 }, 1).every(atom => atom.target.molecule.id === "shown2d" && atom.target.flat)).toBe(true);
    expect(found.atomsAt({ x: 200, y: 160 }, 1)).toEqual([]);
    // Nothing in its drawing refuses: the bond is made at the drop.
    expect(found.refusal(atoms[0]!, held.molecule.atoms[0]!.id, false)).toBeUndefined();
    expect((await targets([])).found.empty).toBe(true);
  });

  it("says, while held over it, what the drawing of a molecule with no model refuses", async () => {
    const labelled = propane("label", 300, 60);
    const typed = { ...labelled, atoms: labelled.atoms.map((atom, i) => i === 2 ? { ...atom, label: "OMe", labelAsGroup: true } : atom) };
    const grouped = { ...propane("groups", 300, 260), rGroups: [{ id: "rg1", rgroupNumber: 1, members: [] }] } as unknown as MoleculeObject;
    const { held, found } = await targets([typed, grouped]);
    const from = held.molecule.atoms[0]!.id;
    expect(found.refusal(found.atomsAt({ x: 300, y: 60 }, 1)[0]!, from, false)).toBe("It has a typed label, which can't be edited in 3D yet.");
    expect(found.refusal(found.atomsAt({ x: 300, y: 260 }, 1)[0]!, from, false)).toBe("It has R-group definitions, which a join would lose.");
    // A dative bond needs a metal on one side.
    const plain = await targets([propane("plain", 300, 60)]);
    expect(plain.found.refusal(plain.found.atomsAt({ x: 300, y: 60 }, 1)[0]!, plain.held.molecule.atoms[0]!.id, true))
      .toBe("a dative bond goes to a metal, and neither atom is one");
  });

  it("makes no refusal of an out-of-date model or of a full carbon, says why a zinc can't be bonded, and asks the pair once for each model", async () => {
    const outdated = await stored(propane("old", 300, 60));
    // The drawing changed since its model was made: out of date.
    const changed = { ...outdated, atoms: outdated.atoms.map((atom, i) => i === 2 ? { ...atom, element: "O" } : atom) };
    const fine = await stored(propane("fine", 300, 260));
    const { held, found } = await targets([changed, fine]);
    // An out-of-date model is no refusal: a new shape is made at the drop, with its look and place.
    const old = found.atomsAt({ x: 300, y: 60 }, 1)[0]!;
    expect(found.refusal(old, held.molecule.atoms[0]!.id, false)).toBeUndefined();
    expect(old.target.model).toBeUndefined();
    expect(old.target.flat?.kept?.show).toBe("3d");
    const atom = found.atomsAt({ x: 300, y: 260 }, 1)[0]!;
    expect(found.refusal(atom, held.molecule.atoms[0]!.id, false)).toBeUndefined();
    const pair = found.pair(atom.target.model!);
    expect(typeof pair).not.toBe("string");
    expect(found.pair(atom.target.model!)).toBe(pair);
    // A full carbon of the other molecule takes the bond now, as a quaternary carbon does in the drawing: no refusal.
    const full = await stored(placed(drawn([["C", 0, 0], ["C", 26, 15], ["C", 52, 0], ["C", 26, 45], ["C", 0, 30]],
      [[1, 2], [2, 3], [2, 4], [2, 5]]), "full", 300, 400));
    const more = await targets([full]);
    const middle = more.found.atomsAt({ x: 326, y: 415 }, 1).find(each => each.index === 1)!;
    expect(more.found.refusal(middle, more.held.molecule.atoms[0]!.id, false)).toBeUndefined();
    // A zinc (the held atom) dropped on a nitrogen of the other with no hydrogen to give takes the dative bond, with either tool: the
    // nitrogen has a lone pair left. What is left is an atom with neither, named by the other molecule's own numbers.
    const complex = placed(drawn([["C", 0, 0], ["N", 26, 15], ["Zn", 52, 0]], [[1, 2], [2, 3]]), "held", 40, 40);
    const amine = await stored(placed(drawn([["C", 0, 0], ["N", 26, 15], ["C", 52, 0], ["C", 26, 45]], [[1, 2], [2, 3], [2, 4]]), "amine", 300, 400));
    const zinc = await targets([amine], complex);
    const nitrogen = zinc.found.atomsAt({ x: 326, y: 415 }, 1).find(each => each.index === 1)!;
    expect(zinc.found.refusal(nitrogen, zinc.held.molecule.atoms[2]!.id, false)).toBeUndefined();
    expect(zinc.found.refusal(nitrogen, zinc.held.molecule.atoms[2]!.id, true)).toBeUndefined();
    const full2 = await targets([full], complex);
    const quaternary = full2.found.atomsAt({ x: 326, y: 415 }, 1).find(each => each.index === 1)!;
    expect(full2.found.refusal(quaternary, full2.held.molecule.atoms[2]!.id, false)).toBe("C2 of the other molecule has no hydrogen or lone pair to give to the zinc");
    // The Dative Bond tool refuses it as well.
    expect(full2.found.refusal(quaternary, full2.held.molecule.atoms[2]!.id, true)).toBeDefined();
  });
});
