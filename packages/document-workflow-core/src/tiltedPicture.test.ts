import { describe, expect, it, vi } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { withFlatDrawingOfTilt } from "./flatDrawing";
import { TILTED_PICTURE_CODE, readTiltedPicture, tiltedPictureExportWarnings, type OpenChemLibStereoReader, type RdkitStereoReading } from "./tiltedPicture";

// The sentences and the rules of the comparison, with readers whose answers are given. What the real ones say of real
// drawings is measured in apps/desktop/src/tiltedPicture.rdkit.test.ts.

/** C[C@H](F)Cl and a double bond to one more carbon, beside each other in one molecule. */
const drawn: MoleculeObject = {
  id: "m", type: "molecule", x: 80, y: 80, width: 60, height: 40, rotation: 0, style: {}, structureFormat: "smiles", structure: "", superatoms: [], rGroups: [],
  atoms: [["c", "C", 100, 100], ["f", "F", 108, 86], ["cl", "Cl", 108, 114], ["n", "N", 84, 100], ["c1", "C", 76, 114], ["c2", "C", 60, 114], ["c3", "C", 52, 128]]
    .map(([id, element, x, y]) => ({ id, element, x, y, formalCharge: 0 })) as MoleculeObject["atoms"],
  bonds: [["b1", "c", "f"], ["b2", "c", "cl"], ["b3", "c", "n"], ["b4", "n", "c1"], ["b5", "c1", "c2"], ["b6", "c2", "c3"]].map(([id, fromAtomId, toAtomId]) =>
    ({ id, fromAtomId, toAtomId, order: id === "b5" ? "double" : "single", ...(id === "b3" ? { display: { bondStyle: "wedge" } } : {}) })) as MoleculeObject["bonds"]
};
const squeezed = (molecule: MoleculeObject): MoleculeObject => ({ ...molecule, atoms: molecule.atoms.map((atom) => ({ ...atom, y: 100 + (atom.y - 100) / 2 })) });
const tilted = withFlatDrawingOfTilt(drawn, squeezed(drawn));
const plain = { ...drawn, atoms: drawn.atoms.slice(0, 4), bonds: drawn.bonds.slice(0, 3).map(({ display: _display, ...bond }) => bond) };

type Places = { center?: "R" | "S"; doubleBond?: "E" | "Z" };
const rdkitReading = ({ center, doubleBond }: Places): RdkitStereoReading => ({
  smiles: `${center}${doubleBond}`,
  centers: center ? [[0, center === "R" ? "cw" : "ccw"]] : [], doubleBonds: doubleBond ? [[4, 5, doubleBond === "E" ? "trans" : "cis"]] : [],
  letters: { centers: center ? [[0, center]] : [], doubleBonds: doubleBond ? [[4, 5, doubleBond]] : [] }
});
/** Readers that find `flat` in the drawing from before the tilt and `picture` in the picture. Every reader is asked for the flat drawing first. */
const isFlat = (molfile: string) => Math.abs(Number(molfile.split("\n")[5]!.slice(10, 20)) - Number(molfile.split("\n")[4]!.slice(10, 20))) >
  0.7 * Math.abs(Number(molfile.split("\n")[5]!.slice(0, 10)) - Number(molfile.split("\n")[4]!.slice(0, 10))) * 14 / 8;
const rdkit = (flat: Places, picture: Places) => vi.fn(async (molfile: string) => rdkitReading(isFlat(molfile) ? flat : picture));
const openChemLib = (flat: Places, picture: Places): OpenChemLibStereoReader => ({
  assertConstrainedLayoutIdentity: () => { if (flat.center !== picture.center || flat.doubleBond !== picture.doubleBond) throw new Error("The layout would change stereochemistry."); },
  perceiveStereoCentersFromMolfile: (molfile) => drawn.atoms.map((_atom, index) =>
    ({ descriptor: (index === 0 ? (isFlat(molfile) ? flat : picture).center : undefined) ?? "unspecified" })),
  perceiveDoubleBondStereoFromMolfile: (molfile) => [{ from: 4, to: 5, descriptor: (isFlat(molfile) ? flat : picture).doubleBond ?? "unspecified" }]
});
const both = (flat: Places, picture: Places) => ({ rdkit: rdkit(flat, picture), openChemLib: openChemLib(flat, picture) });
const R_E: Places = { center: "R", doubleBond: "E" };

describe("what a tilted picture reads as", () => {
  it.each([
    ["the other hand", { ...R_E, center: "S" } as Places, [{ atomId: "c", meant: "R", now: "S",
      message: "Tilted: the picture now shows S here. The molecule is R, as drawn before the tilt." }]],
    ["no hand", { doubleBond: "E" } as Places, [{ atomId: "c", meant: "R", now: "unreadable",
      message: "Tilted: the picture no longer shows R or S here. The molecule is R, as drawn before the tilt." }]],
    ["the other side", { ...R_E, doubleBond: "Z" } as Places, [{ bondId: "b5", meant: "E", now: "Z",
      message: "Tilted: the picture now shows this double bond as Z. The molecule is E, as drawn before the tilt." }]],
    ["no side", { center: "R" } as Places, [{ bondId: "b5", meant: "E", now: "unreadable",
      message: "Tilted: the picture no longer shows this double bond as E or Z. The molecule is E, as drawn before the tilt." }]],
    ["the same", R_E, []]
  ])("%s", async (_name, picture, marks) => {
    expect(await readTiltedPicture(tilted, both(R_E, picture))).toEqual({ marks, readers: { rdkit: true, openChemLib: true } });
  });

  it("lists atoms before bonds", async () => {
    const { marks } = await readTiltedPicture(tilted, both(R_E, { center: "S", doubleBond: "Z" }));
    expect(marks.map((mark) => "atomId" in mark ? mark.atomId : mark.bondId)).toEqual(["c", "b5"]);
  });

  it("says that programs differ where only one reader finds a change", async () => {
    const differ = [{ atomId: "c", meant: "R", now: "readers differ", message: "Tilted: programs read this picture differently here." }];
    const changed: Places = { ...R_E, center: "S" };
    expect((await readTiltedPicture(tilted, { rdkit: rdkit(R_E, changed), openChemLib: openChemLib(R_E, R_E) })).marks).toEqual(differ);
    expect((await readTiltedPicture(tilted, { rdkit: rdkit(R_E, R_E), openChemLib: openChemLib(R_E, changed) })).marks).toEqual(differ);
  });

  it("asks RDKit at the size of the drawing, of a MOL file and of a CDXML file: a change at one of them is a mark", async () => {
    const styled = { ...drawn, style: { bondLengthPx: 32 } }, molecule = withFlatDrawingOfTilt(styled, squeezed(styled));
    const firstBond = (molfile: string) => {
      const [from, to] = [4, 5].map((row) => [0, 10].map((at) => Number(molfile.split("\n")[row]!.slice(at, at + 10)))) as [number[], number[]];
      return Math.hypot(from[0]! - to[0]!, from[1]! - to[1]!);
    };
    const sizes = new Set<string>();
    // The picture turns over at the CDXML size only: half the bond length that the style states.
    const reader = vi.fn(async (molfile: string) => {
      if (isFlat(molfile)) sizes.add(firstBond(molfile).toFixed(2));
      return rdkitReading(!isFlat(molfile) && firstBond(molfile) < 0.75 ? { ...R_E, center: "S" } : R_E);
    });
    expect((await readTiltedPicture(molecule, { rdkit: reader })).marks).toMatchObject([{ atomId: "c", now: "readers differ" }]);
    expect([...sizes]).toEqual(["16.12", "1.50", "0.76"]);
  });

  it("goes on with one reader when the other is missing or fails, and says which ones answered", async () => {
    const changed: Places = { ...R_E, center: "S" };
    const failing = vi.fn(async () => { throw new Error("The engine stopped."); });
    for (const missing of [{}, { rdkit: failing }]) {
      const { marks, readers } = await readTiltedPicture(tilted, { ...missing, openChemLib: openChemLib(R_E, changed) });
      expect(marks.map(({ now }) => now)).toEqual(["S"]);
      expect(readers).toEqual({ rdkit: false, openChemLib: true });
    }
    expect(await readTiltedPicture(tilted, { rdkit: rdkit(R_E, changed) })).toMatchObject({ marks: [{ now: "S" }], readers: { rdkit: true, openChemLib: false } });
  });

  it("asks nobody about a molecule that is not tilted, or that has no stereochemistry", async () => {
    const reader = rdkit(R_E, {});
    for (const molecule of [drawn, withFlatDrawingOfTilt(plain, squeezed(plain))]) {
      expect(await readTiltedPicture(molecule, { rdkit: reader })).toEqual({ marks: [], readers: { rdkit: false, openChemLib: false } });
    }
    expect(reader).not.toHaveBeenCalled();
  });
});

describe("the warning of a file that keeps only the picture", () => {
  it("is one for each molecule that reads differently, numbered as in the file; the readers are loaded once", async () => {
    const load = vi.fn(async () => both(R_E, { center: "S", doubleBond: "Z" }));
    const warnings = await tiltedPictureExportWarnings([drawn, tilted, { ...tilted, id: "n" }], load);
    expect(warnings).toEqual([[2, "m"], [3, "n"]].map(([number, objectId]) => ({ code: TILTED_PICTURE_CODE, severity: "warning", objectId,
      message: `Molecule ${number} is tilted, and this format keeps only the picture. Other programs may read R/S or E/Z differently at 2 places.` })));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("is none for a picture that reads as the drawing, and a general one when RDKit could not check it", async () => {
    expect(await tiltedPictureExportWarnings([tilted], async () => both(R_E, R_E))).toEqual([]);
    for (const load of [async () => ({}), async () => ({ openChemLib: openChemLib(R_E, R_E) }), async () => { throw new Error("no engines"); }]) {
      expect((await tiltedPictureExportWarnings([tilted], load)).map(({ message }) => message)).toEqual([
        "Molecule 1 is tilted, and this format keeps only the picture. ChemDraft could not check how other programs read its R/S and E/Z."]);
    }
  });

  it("loads nothing for a drawing without a tilted molecule that has stereochemistry", async () => {
    const load = vi.fn(async () => ({}));
    expect(await tiltedPictureExportWarnings([drawn, withFlatDrawingOfTilt(plain, squeezed(plain))], load)).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });
});
