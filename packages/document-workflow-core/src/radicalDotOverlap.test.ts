import { describe, expect, it } from "vitest";
import { createEmptyDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { placeRadicalDotsForMolecule, RADICAL_MARK_DEFAULT_PLACEMENT_CODE, radicalDotOverlapWarning, verifyRadicalMarks } from "./index";

/** A methyl radical carbon bonded to an oxygen, the carbon at (`x`, `y`). */
function methoxyRadical(id: string, x: number, y: number, radical: boolean): MoleculeObject {
  return { id, type: "molecule", x: x - 2, y: y - 2, width: 28, height: 16, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", atoms: [
      { id: `${id}_c`, element: "C", formalCharge: 0, x, y, ...(radical ? { markRadicals: 1 } : {}) },
      { id: `${id}_o`, element: "O", formalCharge: 0, x: x + 24, y: y + 12 }
    ], bonds: [{ id: `${id}_b`, fromAtomId: `${id}_c`, toAtomId: `${id}_o`, order: "single" }],
    superatoms: [], rGroups: [] };
}

describe("radical dot overlap warning", () => {
  it("names the atom", () => {
    expect(radicalDotOverlapWarning("S", 0, 1)).toBe("Radical dot on S1 may overlap nearby text (dot 1 of that atom covers an atom " +
      "or an atom label on the page); the dot was not moved, the radical is kept and the dot stays anchored to that atom.");
  });

  it("warns, keeps the dot and refuses nothing when two molecules share a position on an 18x18 page", () => {
    const empty = createEmptyDocument({ title: "crowded", now: new Date(0) });
    const first = methoxyRadical("first", 6, 6, false);
    const second = methoxyRadical("second", 6, 6, true);
    const document = { ...empty, pages: [{ ...empty.pages[0]!, width: 18, height: 18,
      layout: { ...empty.pages[0]!.layout, widthPx: 18, heightPx: 18 }, objects: [first, second] }] };
    const placed = placeRadicalDotsForMolecule(document, "second");
    const page = placed.document.pages[0]!;
    const dots = page.objects.filter(object => object.type === "electron-mark");
    expect(dots).toHaveLength(1);
    expect(dots[0]).toMatchObject({ x: 0, y: 0, width: 18, height: 18, anchor: { objectId: "second", atomId: "second_c" } });
    verifyRadicalMarks(page.objects.find(object => object.id === "second") as MoleculeObject, page.objects);
    expect(placed.warnings).toContain(radicalDotOverlapWarning("C", 0, 1));
    const recorded = page.objects.find(object => object.id === "second") as MoleculeObject;
    expect(recorded.compatibility?.warnings.filter(warning => warning.code === RADICAL_MARK_DEFAULT_PLACEMENT_CODE)
      .map(warning => warning.message)).toEqual(placed.warnings);
  });

  it("checks the other molecules on the page, not only the dot's own", () => {
    // Alone on a large page the dot sits clear of text; a second molecule over that spot draws the warning.
    const empty = createEmptyDocument({ title: "pair", now: new Date(0) });
    const radical = methoxyRadical("radical", 300, 300, true);
    const alone = placeRadicalDotsForMolecule({ ...empty, pages: [{ ...empty.pages[0]!, objects: [radical] }] }, "radical");
    expect(alone.warnings).toEqual([]);
    const dot = alone.document.pages[0]!.objects.find(object => object.type === "electron-mark")!;
    const neighbour = methoxyRadical("neighbour", dot.x + 9, dot.y + 9, false);
    const crowded = placeRadicalDotsForMolecule({ ...empty, pages: [{ ...empty.pages[0]!, objects: [radical, neighbour] }] }, "radical");
    const moved = crowded.document.pages[0]!.objects.find(object => object.type === "electron-mark")!;
    expect({ x: moved.x, y: moved.y }).toEqual({ x: dot.x, y: dot.y });
    expect(crowded.warnings).toEqual([radicalDotOverlapWarning("C", 0, 1)]);
  });
});
