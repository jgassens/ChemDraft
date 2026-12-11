import { describe, expect, it } from "vitest";
import type { DocumentObject, ElectronMarkObject, MoleculeObject } from "@chemdraft/chem-core";
import { nativeRadicalPlacementPointForAtom, planNativeRadicalDots } from "./index";

function carbene(x: number, y: number, markRadicals = 2): MoleculeObject {
  return { id: "molecule", type: "molecule", x: x - 24, y: y - 12, width: 48, height: 24,
    rotation: 0, style: {}, structureFormat: "smiles", structure: "", atoms: [
      { id: "left", element: "C", formalCharge: 0, x: x - 24, y: y + 12 },
      { id: "atom", element: "C", formalCharge: 0, x, y, markRadicals },
      { id: "right", element: "C", formalCharge: 0, x: x + 24, y: y + 12 }
    ], bonds: [
      { id: "b1", fromAtomId: "left", toAtomId: "atom", order: "single" },
      { id: "b2", fromAtomId: "atom", toAtomId: "right", order: "single" }
    ], superatoms: [], rGroups: [] };
}

function dot(id: string, x: number, y: number): ElectronMarkObject {
  return { id, type: "electron-mark", markKind: "radical-dot", x, y, width: 18, height: 18, rotation: 0,
    style: {}, anchor: { kind: "atom", objectId: "molecule", atomId: "atom" } };
}

const overlaps = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < 18 && Math.abs(a.y - b.y) < 18;

describe("planNativeRadicalDots", () => {
  it("places two distinct dots on a carbene, on the page and away from each other", () => {
    const plans = planNativeRadicalDots(carbene(300, 300), [], { width: 792, height: 612 });
    expect(plans).toHaveLength(2);
    expect(plans.map(plan => [plan.atomId, plan.atomIndex, plan.ordinal, plan.defaulted]))
      .toEqual([["atom", 1, 1, false], ["atom", 1, 2, false]]);
    expect(overlaps(plans[0]!, plans[1]!)).toBe(false);
  });

  it("numbers a missing dot after the dots the page already carries", () => {
    const molecule = carbene(300, 300);
    const existing = planNativeRadicalDots({ ...molecule, atoms: molecule.atoms.map(atom =>
      atom.id === "atom" ? { ...atom, markRadicals: 1 } : atom) }, [], { width: 792, height: 612 })[0]!;
    const plans = planNativeRadicalDots(molecule, [dot("kept", existing.x, existing.y)], { width: 792, height: 612 });
    expect(plans).toMatchObject([{ atomId: "atom", ordinal: 2, defaulted: false }]);
    expect(overlaps(plans[0]!, existing)).toBe(false);
  });

  it("places unbounded dots where a page that does not reach them would place them", () => {
    // Far from the page's top-left corner, a page large enough to hold every candidate gives the same frames.
    const onPage = planNativeRadicalDots(carbene(1000, 1000), [], { width: 4000, height: 4000 });
    const unbounded = planNativeRadicalDots(carbene(1000, 1000), [], "unbounded");
    expect(unbounded).toHaveLength(2);
    unbounded.forEach((plan, index) => {
      expect(plan.x).toBeCloseTo(onPage[index]!.x, 9);
      expect(plan.y).toBeCloseTo(onPage[index]!.y, 9);
    });
  });

  it("does not clamp unbounded dots at the page origin", () => {
    const plans = planNativeRadicalDots(carbene(0, 0), [], "unbounded");
    expect(plans).toHaveLength(2);
    expect(plans.some(plan => plan.x < 0 || plan.y < 0)).toBe(true);
    expect(overlaps(plans[0]!, plans[1]!)).toBe(false);
  });

  it("returns nothing for a closed-shell molecule", () => {
    expect(planNativeRadicalDots(carbene(300, 300, 0), [], "unbounded")).toEqual([]);
  });
});

describe("radical placement on a page without a finite size", () => {
  it("ends the second dot's search at an infinite page size", () => {
    const molecule = carbene(300, 300);
    const objects: DocumentObject[] = [molecule, dot("first", 291, 270)];
    const point = nativeRadicalPlacementPointForAtom(molecule, "atom", objects, Infinity, Infinity);
    expect(point).toBeDefined();
    expect(overlaps({ x: point!.x - 9, y: point!.y - 9 }, { x: 291, y: 270 })).toBe(false);
  });

  it("ends when no candidate is free at an infinite page size", () => {
    // Every candidate of every ring is covered, so only a finite reach lets the search end.
    const molecule = carbene(300, 300);
    const cover: ElectronMarkObject = { ...dot("cover", -1e7, -1e7), width: 2e7, height: 2e7 };
    expect(nativeRadicalPlacementPointForAtom(molecule, "atom", [molecule, cover], Infinity, Infinity)).toBeUndefined();
  });

  it("declines a page size that is not a number", () => {
    const molecule = carbene(300, 300);
    expect(nativeRadicalPlacementPointForAtom(molecule, "atom", [molecule, dot("first", 291, 270)], NaN, 612)).toBeUndefined();
  });
});
