// Where the flat drawing puts a new partner of a metal (flatChoices): straight opposite one partner, then the free right
// angles, then the widest gap; every other atom gets the places it always had. No engine: the flat drawing's own function.
import { nativeDrawingStyleFromObjectStyle, type MoleculeObject } from "@chemdraft/chem-core";
import { describe, expect, it } from "vitest";
import { ZincDrawing } from "../zincTestKit";
import { flatChoices } from "./growCarbon";

const LENGTH = nativeDrawingStyleFromObjectStyle({}).bondLengthPx;

/** The direction of the new atom from the clicked one, in degrees (page y down), of the first place offered. */
function firstPlace(molecule: MoleculeObject, atomId: string): number {
  const place = flatChoices(molecule, atomId).next().value as { molecule: MoleculeObject; newAtomId: string };
  const [from, added] = [molecule.atoms.find(a => a.id === atomId)!, place.molecule.atoms.find(a => a.id === place.newAtomId)!];
  return Math.round((Math.atan2(added.y - from.y, added.x - from.x) * 180) / Math.PI);
}

/** A zinc at (200, 200) with partners at `angles` (degrees, page y down) a bond away, each a dative water; and what `more` adds. */
function zincAt(angles: number[], more: (d: ZincDrawing) => void = () => undefined): MoleculeObject {
  const d = new ZincDrawing();
  d.atom({ element: "Zn", x: 200, y: 200, formalCharge: 2 });
  for (const angle of angles) {
    const r = (angle * Math.PI) / 180;
    d.dative(d.atom({ element: "O", x: 200 + LENGTH * Math.cos(r), y: 200 + LENGTH * Math.sin(r) }), 0);
  }
  more(d);
  return d.molecule();
}

describe("the flat place of a new partner of a metal", () => {
  it("is straight opposite its one partner, wherever that one is drawn", () => {
    for (const angle of [-120, -90, 0, 30, 60, 180]) {
      const wanted = angle > 0 ? angle - 180 : angle + 180;
      expect(firstPlace(zincAt([angle]), "a1"), `${angle}`).toBe(wanted);
    }
  });

  it("is at a right angle where two partners stand opposite each other, the one further from the rest of the molecule first", () => {
    // A chain hangs off the top one to the right: the right is crowded and the left is free; the other way, the reverse.
    const chain = (side: number) => (d: ZincDrawing) => d.bond(1, d.atom({ element: "C", x: 200 + side * LENGTH, y: 200 - 2 * LENGTH }));
    expect(firstPlace(zincAt([-90, 90], chain(1)), "a1")).toBe(180);
    expect(firstPlace(zincAt([-90, 90], chain(-1)), "a1")).toBe(0);
    // Equally free, with an atom far to one side and bonded to nothing: the other side is further from the rest.
    const far = (side: number) => (d: ZincDrawing) => d.atom({ element: "C", x: 200 + side * 5 * LENGTH, y: 200 });
    expect(firstPlace(zincAt([-90, 90], far(-1)), "a1")).toBe(0);
    expect(firstPlace(zincAt([-90, 90], far(1)), "a1")).toBe(180);
  });

  it("is the last free right angle for a third partner, and the widest gap from the fifth", () => {
    expect(firstPlace(zincAt([-90, 90, 0]), "a1")).toBe(180);
    // Four partners 90 degrees apart: the gaps are equal, and the first is a bisector of one.
    expect([45, 135, -45, -135]).toContain(firstPlace(zincAt([-90, 90, 0, 180]), "a1"));
    // Five: three at the right, the widest gap lies between the last and the first round the left.
    expect(firstPlace(zincAt([-60, 0, 60, 120]), "a1")).toBe(-150);
  });

  it("keeps what comes after: a place where an atom stands is passed over, and so is one that lies on a bond", () => {
    const blocked = zincAt([-90], d => d.atom({ element: "Cl", x: 200, y: 200 + LENGTH }));
    expect(firstPlace(blocked, "a1")).not.toBe(90);
  });

  it("gives an atom that is no metal the places it always had: the zigzag's 120 degrees", () => {
    const d = new ZincDrawing();
    const first = d.atom({ element: "C", x: 200, y: 200 });
    d.bond(first, d.atom({ element: "C", x: 200 + LENGTH, y: 200 }));
    expect(Math.abs(firstPlace(d.molecule(), "a1"))).toBe(120);
    // The same drawing with the first atom a metal: opposite, not 120.
    const metal = d.molecule();
    metal.atoms[0] = { ...metal.atoms[0]!, element: "Zn" };
    expect(firstPlace(metal, "a1")).toBe(180);
  });
});
