import { describe, expect, it } from "vitest";
import { createEmptyDocument, type ElectronMarkObject, type MoleculeObject } from "@chemdraft/chem-core";
import {
  compareRadicalAtomCounts, drawnRadicalCount, isDOrFBlockMetal, isRadicalRepresentationRefusal, placeRadicalDotsForMolecule,
  RADICAL_MARK_DEFAULT_PLACEMENT_CODE, radicalAtomStatesFromEngineJson, replaceMovedRadicalDots, smilesTextNeedingRadicalReading
} from "./index";

const atom = (atomicNumber: number, radicals: number) => ({ atomicNumber, radicals });

describe("compareRadicalAtomCounts (shared by the CLI and desktop SMILES paste)", () => {
  it("passes matching per-atom radicals", () => {
    expect(() => compareRadicalAtomCounts("C[CH2]", [atom(6, 0), atom(6, 1)], [atom(6, 0), atom(6, 1)])).not.toThrow();
  });

  it("refuses a main-group radical the drawing would drop, naming the atom ([Na]: RDKit's molblock omits it)", () => {
    let error: unknown;
    try { compareRadicalAtomCounts("[Na]", [atom(11, 1)], [atom(11, 0)], ["Na"]); } catch (caught) { error = caught; }
    expect(isRadicalRepresentationRefusal(error)).toBe(true);
    expect((error as Error).message).toBe('SMILES "[Na]": atom 1 (Na) carries 1 radical electron, but the drawing would carry 0; ' +
      "ChemDraft refuses rather than change the radical.");
  });

  it("reads a d- or f-block metal as closed-shell on both sides: [Cu], [Cu+2], [Gd+3] pass drawn without a dot", () => {
    expect(() => compareRadicalAtomCounts("[Cu]", [atom(29, 1)], [atom(29, 0)], ["Cu"])).not.toThrow();
    expect(() => compareRadicalAtomCounts("[Gd+3]", [atom(64, 1)], [atom(64, 0)])).not.toThrow();
    expect(() => compareRadicalAtomCounts("[Cu+2].[O-]S(=O)(=O)[O-]", [atom(29, 1), atom(8, 0), atom(16, 0), atom(8, 0), atom(8, 0), atom(8, 0)],
      undefined)).not.toThrow();
  });

  it("names the element from its atomic number when no drawn element is given", () => {
    expect(() => compareRadicalAtomCounts("[Ga+]", [atom(31, 2)], [atom(31, 0)]))
      .toThrow('SMILES "[Ga+]": atom 1 (Ga) carries 2 radical electrons, but the drawing would carry 0');
  });

  it("refuses a radical input it cannot read back, or cannot match atom by atom", () => {
    expect(() => compareRadicalAtomCounts("[CH3]", [atom(6, 1)], undefined))
      .toThrow('SMILES "[CH3]": atom 1 carries 1 radical electron, but RDKit could not read the drawn structure back to verify it.');
    expect(() => compareRadicalAtomCounts("[CH3]", [atom(6, 1)], [atom(6, 1), atom(1, 0)])).toThrow("cannot be matched one to one");
    expect(() => compareRadicalAtomCounts("CC", [atom(6, 0), atom(6, 0)], undefined)).not.toThrow();
  });

  it("refuses a radical the drawing would add", () => {
    expect(() => compareRadicalAtomCounts("CC", [atom(6, 0), atom(6, 0)], [atom(6, 0), atom(6, 0), atom(6, 1)]))
      .toThrow('SMILES "CC" carries no radical, but the drawing would carry 1 radical electron on its atom 3 (C)');
  });
});

describe("the d- and f-block metal ruling (never a radical for drawing purposes)", () => {
  it("covers the transition metals, lanthanides and actinides, and nothing in the main groups", () => {
    for (const z of [21, 24, 25, 26, 27, 29, 30, 39, 46, 48, 57, 64, 71, 72, 78, 80, 89, 92, 103, 104, 112]) expect(isDOrFBlockMetal(z), String(z)).toBe(true);
    for (const z of [1, 3, 5, 6, 7, 8, 11, 12, 13, 17, 19, 20, 31, 35, 50, 56, 81, 82, 83, 88]) expect(isDOrFBlockMetal(z), String(z)).toBe(false);
    expect(drawnRadicalCount(29, 1)).toBe(0);
    expect(drawnRadicalCount(17, 1)).toBe(1);
  });

  it("applies when RDKit's per-atom graph is read: [Cu+2] has no radical, [CH3] keeps its own", () => {
    const json = JSON.stringify({ defaults: { atom: { z: 6, nRad: 0 } }, molecules: [{ atoms: [{ z: 29, nRad: 1 }, { nRad: 1 }, { z: 64, nRad: 1 }] }] });
    expect(radicalAtomStatesFromEngineJson(json)).toEqual([{ radicals: 0 }, { radicals: 1 }, { radicals: 0 }]);
  });
});

describe("smilesTextNeedingRadicalReading (what only RDKit's reading can check)", () => {
  it.each([
    ["CC1(C)CCCC(C)(C)N1[O]", 'atom 11 (O), the bracket "[O]" at character 19'],
    ["[CH3]", 'atom 1 (C), the bracket "[CH3]" at character 1'],
    ["[Cl]", 'atom 1 (Cl), the bracket "[Cl]" at character 1'],
    ["ClC[Na]", 'atom 3 (Na), the bracket "[Na]" at character 4'],
    ["[Cu+2].[O-]S(=O)(=O)[O-]", 'atom 2 (O), the bracket "[O-]" at character 8'],
    ["c1cc[se]c1", 'atom 4 (Se), the bracket "[se]" at character 5'],
    ["C |^1:0|", 'the CXSMILES "|" at character 3 ("|^1:0|")']
  ])("names what %s needs read", (smiles, feature) => {
    expect(smilesTextNeedingRadicalReading(smiles)).toBe(feature);
  });

  it.each(["CCO", "c1ccccc1Cl", "[Cu+2]", "[Fe+3].[Cu]", "Cl[Pt]Cl", "[Gd+3]"])("needs nothing read for %s", smiles => {
    expect(smilesTextNeedingRadicalReading(smiles)).toBeUndefined();
  });
});

describe("replaceMovedRadicalDots (a repeat paste moves its molecule after the dots were placed)", () => {
  const methyl = (id: string, x: number, y: number): MoleculeObject => ({ id, type: "molecule", x: x - 2, y: y - 2, width: 4, height: 4,
    rotation: 0, style: {}, structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
    atoms: [{ id: `${id}_c`, element: "C", formalCharge: 0, x, y, markRadicals: 1 }], bonds: [] });
  const dots = (document: ReturnType<typeof createEmptyDocument>, moleculeId: string) => document.pages[0]!.objects.filter(
    (object): object is ElectronMarkObject => object.type === "electron-mark" && object.anchor.objectId === moleculeId);
  const shift = (document: ReturnType<typeof createEmptyDocument>, ids: readonly string[], dx: number) => ({ ...document,
    pages: document.pages.map(page => ({ ...page, objects: page.objects.map(object => !ids.includes(object.id) ? object
      : object.type === "molecule" ? { ...object, x: object.x + dx, atoms: object.atoms.map(atom => ({ ...atom, x: atom.x + dx })) }
        : { ...object, x: (object as ElectronMarkObject).x + dx }) })) });

  it("re-places a dot placed over the previous paste beside its atom at the final spot, without a false warning", () => {
    const empty = createEmptyDocument({ title: "repeat", now: new Date(0) });
    const first = placeRadicalDotsForMolecule({ ...empty, pages: [{ ...empty.pages[0]!, objects: [methyl("first", 300, 300)] }] }, "first").document;
    const [firstDot] = dots(first, "first");
    // The second paste lands exactly over the first, so its dot dodges the first dot and may warn.
    const before = placeRadicalDotsForMolecule({ ...first, pages: [{ ...first.pages[0]!,
      objects: [...first.pages[0]!.objects, methyl("second", 300, 300)] }] }, "second").document;
    const inserted = ["second", ...dots(before, "second").map(dot => dot.id)];
    const after = replaceMovedRadicalDots(before, shift(before, inserted, 60), inserted);
    const [secondDot, ...rest] = dots(after, "second");
    expect(rest).toEqual([]);
    expect(secondDot!.x - 60).toBeCloseTo(firstDot!.x, 9);
    expect(secondDot!.y).toBeCloseTo(firstDot!.y, 9);
    const second = after.pages[0]!.objects.find(object => object.id === "second") as MoleculeObject;
    expect(second.compatibility?.warnings.filter(warning => warning.code === RADICAL_MARK_DEFAULT_PLACEMENT_CODE) ?? []).toEqual([]);
    expect(second.atoms[0]!.markRadicals).toBe(1);
  });

  it("keeps a dot that was not where automatic placement put it (a user's), moved with its molecule", () => {
    const empty = createEmptyDocument({ title: "kept", now: new Date(0) });
    const placed = placeRadicalDotsForMolecule({ ...empty, pages: [{ ...empty.pages[0]!, objects: [methyl("m", 300, 300)] }] }, "m").document;
    const [dot] = dots(placed, "m");
    const nudged = { ...placed, pages: [{ ...placed.pages[0]!, objects: placed.pages[0]!.objects.map(object =>
      object.id === dot!.id ? { ...dot!, x: dot!.x + 3 } : object) }] };
    const inserted = ["m", dot!.id];
    const moved = shift(nudged, inserted, 60);
    expect(replaceMovedRadicalDots(nudged, moved, inserted)).toBe(moved);
  });
});
