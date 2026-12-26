// Beside flatDrawingMainParity.test.ts: a tilted molecule with a turn of its own and a stereocenter, joined to another
// molecule as the host or as the one absorbed. "Show the flat drawing again" must then give the flat drawing at the angle
// on the page it had before the join, with the same R/S. At main d5907f9da the join left the flat drawing unturned; it
// is turned by the molecule's `rotation` when `nativeMoleculeAtomsOnPage` carries the record on with
// `withFlatDrawingMoved(..., { turnDegrees: molecule.rotation })`.
import { applyPatches, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { isTilted, normalizeNativeMoleculeGeometry, stereoPerceptionMolfile } from "@chemdraft/document-workflow-core";
import { transformPointForObject } from "@chemdraft/layout-engine";
import { perceiveStereoCentersFromMolfile } from "@chemdraft/ocl-adapter";
import { describe, expect, it } from "vitest";
import {
  applyFreeformSingleBondToolAtPoint, createPhase4Document, showFlatDrawing, tiltNativeMoleculeProjectedPlane
} from "./documentWorkflow";

/** A chain with a stereocenter (C3: F wedged, O, the chain, H): its R/S does not depend on what is joined at a0. */
function stereoMolecule(rotation: number): MoleculeObject {
  const points: [string, number, number][] = [["C", 100, 140], ["C", 125, 115], ["C", 150, 140], ["C", 175, 115], ["O", 200, 140], ["F", 175, 85]];
  const atoms = points.map(([element, x, y], index) => ({ id: `a${index}`, element, x, y, formalCharge: 0 }));
  const bonds = [[0, 1], [1, 2], [2, 3], [3, 4], [3, 5]].map(([from, to], index) => ({
    id: `b${index}`, fromAtomId: `a${from}`, toAtomId: `a${to}`, order: "single" as const,
    ...(index === 4 ? { display: { bondStyle: "wedge" as const } } : {})
  }));
  return normalizeNativeMoleculeGeometry({
    id: "mol", type: "molecule", x: 0, y: 0, width: 0, height: 0, rotation, style: {},
    structureFormat: "smiles", structure: "CCC[C@@H](O)F", superatoms: [], rGroups: [], atoms, bonds
  });
}

function otherMolecule(): MoleculeObject {
  return normalizeNativeMoleculeGeometry({
    id: "other", type: "molecule", x: 0, y: 0, width: 0, height: 0, rotation: 0, style: {},
    structureFormat: "smiles", structure: "CC", superatoms: [], rGroups: [],
    atoms: [{ id: "o0", element: "C", x: 400, y: 140, formalCharge: 0 }, { id: "o1", element: "C", x: 425, y: 115, formalCharge: 0 }],
    bonds: [{ id: "ob0", fromAtomId: "o0", toAtomId: "o1", order: "single" }]
  });
}

const moleculeOf = (document: ChemDraftDocument, id: string) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.id === id && object.type === "molecule")!;

/** The fluorine's bond on the page: from the stereocenter to F, as an angle in degrees, and the center's R/S. */
function centerOnPage(molecule: MoleculeObject): { degrees: number; descriptor: string } {
  const fluorine = molecule.atoms.find(atom => atom.element === "F")!;
  const bond = molecule.bonds.find(candidate => candidate.fromAtomId === fluorine.id || candidate.toAtomId === fluorine.id)!;
  const center = molecule.atoms.find(atom => atom.id === (bond.fromAtomId === fluorine.id ? bond.toAtomId : bond.fromAtomId))!;
  const [from, to] = [center, fluorine].map(atom => transformPointForObject(molecule, atom));
  const descriptor = perceiveStereoCentersFromMolfile(stereoPerceptionMolfile(molecule))[molecule.atoms.indexOf(center)]!.descriptor;
  return { degrees: Math.atan2(to!.y - from!.y, to!.x - from!.x) * 180 / Math.PI, descriptor };
}

/** Degrees between two angles, whichever way round. */
const apart = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

describe("a tilted, turned molecule joined to another keeps its flat drawing's angle on the page", () => {
  it.each([37, 90])("at rotation %i, as host and as the absorbed molecule", rotation => {
    const empty = createPhase4Document("Join turn");
    const placed = applyPatches(empty, [stereoMolecule(rotation), otherMolecule()]
      .map(object => ({ op: "addObject" as const, pageId: empty.pages[0]!.id, object })));
    const flat = moleculeOf(placed, "mol");
    const middle = { x: flat.x + flat.width / 2, y: flat.y + flat.height / 2 };
    const tilted = tiltNativeMoleculeProjectedPlane(placed, "mol", middle, 0.31, 0.63, { tiltYRad: -0.27, persistTransform: true }).document;
    expect(isTilted(moleculeOf(tilted, "mol"))).toBe(true);
    const before = centerOnPage(moleculeOf(showFlatDrawing(tilted, "mol"), "mol"));
    expect(before.descriptor).toMatch(/^[RS]$/);

    const found = (["mol", "other"] as const).map(host => {
      const from = moleculeOf(tilted, host), target = moleculeOf(tilted, host === "mol" ? "other" : "mol");
      // Dropped where the tool finds the first atom it joins to (it reads atoms as stored, as flatDrawingMainParity's join
      // does); never on the stereocenter or its fluorine, so that the center stays what it was.
      const drops = target.atoms.filter(atom => !["a3", "a5"].includes(atom.id));
      const joined = drops.map(atom => applyFreeformSingleBondToolAtPoint(tilted, host, from.atoms[0]!.id, atom))
        .find(document => document.pages[0]!.objects.length === 1);
      if (!joined) throw new Error(`${rotation} from ${host}: no drop joins the two molecules`);
      const after = centerOnPage(moleculeOf(showFlatDrawing(joined, host), host));
      return { host, descriptor: after.descriptor, off: apart(after.degrees, before.degrees) };
    });
    // Both joins at once, so that a failure names each.
    expect(found).toEqual(found.map(({ host }) => ({ host, descriptor: before.descriptor, off: expect.closeTo(0, 6) })));
  });
});
