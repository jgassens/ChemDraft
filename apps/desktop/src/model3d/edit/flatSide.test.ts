// The first 3D shape of a molecule a held model is dropped on (`flatModelSide`): a molecule shown in 2D only takes the held
// model's look and size, the atom dropped on standing where the page draws it; an out-of-date model keeps its own.
import { defaultModel3dSettings, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { quatFromAxisAngle } from "../../interaction/rotation3d";
import { model3dDrawingView } from "../view";
import { coneShape, fakeTools } from "./editTestKit";
import { flatModelSide } from "./flatSide";

const UNITS = 20;
const WHITE = { color: "#ffffff", dark: false };

function chain(count: number): MoleculeObject {
  const ids = "abcdefgh".slice(0, count).split("");
  return {
    id: "n", type: "molecule", x: 300, y: 85, width: 26 * (count - 1), height: 15, rotation: 0, style: {},
    structureFormat: "molfile-v2000", structure: "",
    atoms: ids.map((id, i) => ({ id, element: "C", x: 300 + 26 * i, y: i % 2 ? 85 : 100, formalCharge: 0 })),
    bonds: ids.slice(1).map((id, i) => ({ id: `${ids[i]}${id}`, fromAtomId: ids[i]!, toAtomId: id, order: "single" as const })),
    superatoms: [], rGroups: []
  };
}

/** 3D Workshop's first shape as the tests make it: the drawing flat, at 20 units per Å, its middle where the drawing's is. */
async function firstShape(molecule: MoleculeObject) {
  const coords = Float64Array.from(molecule.atoms.flatMap(atom => [atom.x / UNITS, -atom.y / UNITS, 0]));
  const cone = await coneShape(molecule, [...coords]);
  return {
    status: "ready" as const,
    shape: {
      source: "embedded" as const, coords, givenHydrogens: { coords: cone.hydrogens, parents: [...cone.hydrogenParents] },
      view: model3dDrawingView({ rotation: quatFromAxisAngle([1, 0.2, 0], 0.3), unitsPerAngstrom: UNITS, offset: { x: 0, y: 0 } })
    }
  };
}

describe("the first shape of a molecule a model is dropped on", () => {
  const held = { ...defaultModel3dSettings, style: "space-filling" as const, look: "flat" as const };

  it("takes the held model's look and size, with the atom dropped on where the page draws it", async () => {
    const molecule = chain(3);
    const side = await flatModelSide({
      molecule, firstShape: () => firstShape(molecule), tools: fakeTools().tools, paper: WHITE, signal: new AbortController().signal, show: "3d",
      look: { settings: held, unitsPerAngstrom: 56, at: { atomId: "b", x: 326, y: 85 } }
    });
    if ("status" in side) throw new Error(side.reason);
    expect(side.place.unitsPerAngstrom).toBe(56);
    expect(side.settings).toEqual(held);
    expect(side.record.settings).toEqual(held);
    const dropped = side.atoms.find(atom => atom.id === "b")!;
    expect(Math.hypot(dropped.x - 326, dropped.y - 85)).toBeLessThan(0.05);
  });

  it("keeps an out-of-date model's own look and size", async () => {
    const molecule = chain(3);
    const kept = { settings: { ...defaultModel3dSettings, style: "wireframe" as const }, show: "both" as const, offset: { x: 40, y: 0 } };
    const side = await flatModelSide({
      molecule, firstShape: () => firstShape(molecule), tools: fakeTools().tools, paper: WHITE, signal: new AbortController().signal, show: "3d",
      kept, look: { settings: held, unitsPerAngstrom: 56, at: { atomId: "b", x: 326, y: 85 } }
    });
    if ("status" in side) throw new Error(side.reason);
    expect(side.place.unitsPerAngstrom).toBe(UNITS);
    expect(side.settings).toEqual(kept.settings);
    expect(side.place.offset).toEqual(kept.offset);
  });
});
