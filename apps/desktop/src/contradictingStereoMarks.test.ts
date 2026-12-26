// A center drawn with a wedge on one bond and a hash on its drawn H (or the reverse): the right-click
// letter (OpenChemLib), Copy As SMILES (RDKit) and every other reader give one answer, the drawing's,
// while what is saved or copied keeps both marks (chem-core/readerStereoMarks.ts).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportDocumentToCdx, exportDocumentToCdxml, importCdx, openChemDraftPayload } from "@chemdraft/cdx-compat";
import { moleculeToMolfileV2000, readerMolfile, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { parseMolfileGraph } from "@chemdraft/clipboard-adapter";
import {
  chemicalIdentityMolfile, inspectHydrogenNormalizedIdentity, liveStereoPerceptionMolfile, moleculeToInteropMolfile, stereoPerceptionMolfile
} from "@chemdraft/document-workflow-core";
import { nativeBondOrderResolution } from "@chemdraft/layout-engine";
import * as ocl from "@chemdraft/ocl-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import {
  contradictingMarkDrawings, cyclooctanol, fourAround, markMolecule, ringAlcohol, swappedMarks, type MarkDrawing
} from "../../../packages/chem-core/src/readerStereoMarks.fixture";
import { ensureRdkit, resetRdkitForTesting, type RdkitMinimalModule } from "../../../packages/rdkit-adapter/src/conformer";
import { relayoutMolfile2DWithRdkit } from "../../../packages/rdkit-adapter/src/relayout2d";
import { installRealRdkitModuleLoader } from "../../../packages/rdkit-adapter/src/testing";
import {
  analysisFacingStructure, copyAsMolfileForExport, copyAsSmiles, createNativeMolfileMolecule, createPhase4Document, flattenSpunMolecule
} from "./documentWorkflow";
import { quatFromAxisAngle, quatToViewMatrix } from "./interaction/rotation3d";
import { pluginFacingStructure } from "./plugins/selectionSnapshot";
import { stereoReadoutLabel } from "./stereoReadout";
import { exportStructureListSdf } from "./structureListExport";

// The app fetches the engine as a browser does; here the same vendored engine is read from disk.
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: () => undefined }));

let rdkit: RdkitMinimalModule;
beforeAll(async () => {
  installRealRdkitModuleLoader();
  rdkit = await ensureRdkit();
  await ocl.ensureOclResources();
}, 120_000);
afterAll(() => resetRdkitForTesting());

const drawings = contradictingMarkDrawings.flatMap(drawing => [drawing, swappedMarks(drawing)]);
const documentWith = (molecule: MoleculeObject): ChemDraftDocument => {
  const document = createPhase4Document("Marks");
  return { ...document, pages: [{ ...document.pages[0]!, objects: [molecule] }] };
};
const index = (molecule: MoleculeObject, atom: string | number) => molecule.atoms.findIndex(({ id }) => id === `a${atom}`);

/** Letter by atom of the drawing, "R" or "S", of the centers of `letters`. */
type Letters = Record<string, string | undefined>;
const rightClick = (molecule: MoleculeObject, letters: MarkDrawing["letters"]): Letters => Object.fromEntries(Object.keys(letters)
  .map(atom => [atom, stereoReadoutLabel({ molecule, atomId: `a${atom}` }, ocl)?.replace("Stereocenter: ", "")]));

/** The letters RDKit reads in the SMILES it wrote for `source`, by atom of `molecule`. */
async function smilesLetters(source: string, molecule: MoleculeObject, letters: MarkDrawing["letters"]): Promise<{ smiles: string; letters: Letters }> {
  const { smiles, smilesAtomOrder } = (await computeStructureIdentifiers(source, { includeAtomStates: true }))!;
  const read = rdkit.get_mol(smiles!, JSON.stringify({ removeHs: false }))! as unknown as { get_stereo_tags(): string; delete(): void };
  try {
    const tags = (JSON.parse(read.get_stereo_tags()) as { CIP_atoms: [number, string][] }).CIP_atoms;
    return { smiles: smiles!, letters: Object.fromEntries(Object.keys(letters).map(atom =>
      [atom, tags.find(([place]) => smilesAtomOrder![place] === index(molecule, atom))?.[1].replace(/[()]/g, "")])) };
  } finally { read.delete(); }
}

describe("the right-click letter and the copied SMILES", () => {
  it.each(drawings)("$name", async drawing => {
    for (const turn of [0, 37, 90, 180]) for (const shuffle of [0, 5]) for (const mirror of [false, true]) {
      const molecule = markMolecule(drawing, { turn, shuffle, mirror });
      const { letters } = mirror ? swappedMarks(drawing) : drawing;
      expect(rightClick(molecule, letters)).toEqual(letters);
      const copied = await smilesLetters(liveStereoPerceptionMolfile(molecule).molfile, molecule, letters);
      expect(copied.letters).toEqual(letters);
      expect(await copyAsSmiles(documentWith(molecule))).toBe(copied.smiles);
    }
  });

  // The letters by hand, Br, Cl, F by rank. Where the H's hash is kept (the 185.8 row and the H on a plain bond), the H
  // is behind and the three turn left as drawn: S. Where the H's mark is left out (the 186.2 row and the plain bond on
  // the marked one), F comes forward and the H lies in the page: seen from the side away from it, they turn right: R.
  it.each([
    ["a gap of 186.2 degrees around the marked bond", [270, 183.1, 356.9, 90], "R"],
    ["a gap of 185.8 degrees around it", [270, 182.9, 357.1, 90], "S"],
    ["the H on top of a plain bond", [240, 120, 0, 120], "S"],
    ["a plain bond on top of the marked one", [0, 0, 120, 240], "R"]
  ] as const)("agree at the limit: %s", async (_name, angles, letter) => {
    for (const turn of [0, 37, 90, 180]) {
      const molecule = markMolecule(fourAround(angles), { turn });
      expect(rightClick(molecule, { 0: letter })).toEqual({ 0: letter });
      expect((await smilesLetters(liveStereoPerceptionMolfile(molecule).molfile, molecule, { 0: letter })).letters).toEqual({ 0: letter });
    }
  });
});

/** The letter right-click shows for atom 0, after checking that the copied SMILES has the same one. */
async function agreedLetter(molecule: MoleculeObject): Promise<string | undefined> {
  const letter = rightClick(molecule, { 0: "R" })["0"];
  const copied = await smilesLetters(liveStereoPerceptionMolfile(molecule).molfile, molecule, { 0: "R" });
  expect(copied.letters["0"]).toBe(letter);
  return letter;
}

/** A point at `degrees`, `x` to the right of the center. */
const point = (degrees: number, x = 0): [number, number] =>
  [x + 1.5 * Math.cos(degrees * Math.PI / 180), 1.5 * Math.sin(degrees * Math.PI / 180)];

// The letters the InChI program gives for the drawing without the H, where it decides that drawing: from a
// bend of about 3 degrees (both carbons) on. Under that it reads none, and every reader is given the H's mark.
describe("near a straight cross", () => {
  // Butan-2-ol with the OH up on a wedge, the H down on a hash and the carbons left and right, both bent
  // toward the OH by `bend`.
  const butanol = (left: number, right: number, hydrogen?: number): MarkDrawing => ({
    name: "butan-2-ol as a cross",
    atoms: [["C", 0, 0], ["C", ...point(180 - left)], ["C", ...point(right)], ["C", point(right)[0] + 1.5, point(right)[1]],
      ["O", ...point(90)], ...(hydrogen === undefined ? [] : [["H", ...point(hydrogen)] as const])],
    bonds: [[0, 1], [0, 2], [2, 3], [0, 4, "wedge"], ...(hydrogen === undefined ? [] : [[0, 5, "hashed"] as const])],
    letters: {}
  });

  it.each([0, 0.04, 0.2, 1, -0.04, -0.2, -1])("butan-2-ol, carbons bent %s degrees", async bend => {
    for (const [left, right] of [[bend, bend], [bend, 0], [0, bend]] as const) for (const hydrogen of [270, 255, 285]) {
      expect(await agreedLetter(markMolecule(butanol(left, right, hydrogen)))).toBe("R");
    }
  });

  it.each([[-12, "R"], [-5, "R"], [5, "S"], [12, "S"]] as const)("butan-2-ol, carbons bent %s degrees: %s", async (bend, letter) => {
    expect(await agreedLetter(markMolecule(butanol(bend, bend)))).toBe(letter);
    for (const hydrogen of [270, 255, 285]) {
      expect(await agreedLetter(markMolecule(butanol(bend, bend, hydrogen)))).toBe(letter);
    }
  });

  // F up on a wedge, H down on a hash, Cl left and Br right, both bent toward the F by `bend`.
  const halogens = (bend: number, hydrogen: number) => fourAround([90, 180 - bend, bend, hydrogen]);
  const withoutHydrogen = (drawing: MarkDrawing): MarkDrawing =>
    ({ ...drawing, atoms: drawing.atoms.slice(0, -1), bonds: drawing.bonds.slice(0, -1) });

  it.each([0, 1, -1])("halogens bent %s degrees: R", async bend => {
    for (const hydrogen of [270, 285]) for (const turn of [0, 37, 90, 180]) {
      expect(await agreedLetter(markMolecule(halogens(bend, hydrogen), { turn }))).toBe("R");
    }
  });

  it.each([
    [-60, "R"], [-46, "R"], [-30, "R"], [-5, "R"], [3.2, "S"], [30, "S"], [44, "S"], [46, "S"], [48, "S"], [60, "S"]
  ] as const)("halogens bent %s degrees: %s", async (bend, letter) => {
    for (const turn of [0, 37, 90, 180]) {
      expect(await agreedLetter(markMolecule(withoutHydrogen(halogens(bend, 270)), { turn }))).toBe(letter);
      for (const hydrogen of [270, 285]) {
        expect(await agreedLetter(markMolecule(halogens(bend, hydrogen), { turn }))).toBe(letter);
      }
    }
  });
});

// The H hashed opposite must not change the letter of the drawing without it: S, mirrored R.
describe("a ring carbon of a regular ring of 5 to 12 atoms", () => {
  it.each([5, 6, 7, 8, 9, 10, 11, 12])("%s atoms: the letter of the drawing without the H", async size => {
    for (const inward of [true, false]) for (const tilt of [-10, 0, 10]) {
      for (const [turn, mirror] of [[0, false], [37, false], [180, false], [0, true], [90, true]] as const) {
        const letter = mirror ? "R" : "S";
        const bare = markMolecule(ringAlcohol(size, inward, tilt, false), { turn, mirror });
        expect(await agreedLetter(bare)).toBe(letter);
        expect(await agreedLetter(markMolecule(ringAlcohol(size, inward, tilt), { turn, mirror }))).toBe(letter);
      }
    }
  }, 60_000);
});

describe("a ring carbon of a regular eight-membered ring", () => {
  it.each([["the OH outward, the H inward", 1.5, -1.2], ["the OH inward, the H outward", -1.2, 1.5]] as const)(
    "%s: one answer in 48 positions", async (_name, oxygen, hydrogen) => {
      const drawing = cyclooctanol(oxygen, hydrogen);
      for (let step = 0; step < 48; step += 1) {
        const molecule = markMolecule(drawing, { turn: step * 7.5 });
        expect(await agreedLetter(molecule)).toBe(drawing.letters[0]);
        // The same from the molfile text, as a file that was opened and kept.
        const text = moleculeToMolfileV2000(molecule, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents;
        expect(ocl.perceiveStereoCentersFromMolfile(text)[0]!.descriptor).toBe(drawing.letters[0]);
        expect((await smilesLetters(text, molecule, drawing.letters)).letters).toEqual(drawing.letters);
      }
    }, 60_000);
});

describe("the other readers", () => {
  it.each(drawings)("$name", async drawing => {
    const molecule = markMolecule(drawing);
    const { smiles, letters } = await smilesLetters(stereoPerceptionMolfile(molecule), molecule, drawing.letters);
    expect(letters).toEqual(drawing.letters);
    // Analysis, InChI and names; the identity check of a plugin's edit; a plugin.
    for (const text of [analysisFacingStructure(molecule).structure, chemicalIdentityMolfile(molecule), pluginFacingStructure(molecule).structure]) {
      expect((await smilesLetters(text, molecule, drawing.letters)).letters).toEqual(drawing.letters);
    }
    const inchi = (await computeStructureIdentifiers(analysisFacingStructure(molecule).structure))!.inchi;
    expect(inchi).toBe((await computeStructureIdentifiers(smiles))!.inchi);
    // A plugin reads with its own engine, so its text has the mark left out already.
    const handed = pluginFacingStructure(molecule).structure;
    expect(readerMolfile(handed)).toBe(handed);
    expect(handed).not.toBe(chemicalIdentityMolfile(molecule));
    // Clean Up, both engines: the drawing it makes reads as this one.
    const drawn = stereoPerceptionMolfile(molecule);
    for (const tidy of [ocl.relayoutMolfile2D(drawn).molfile, relayoutMolfile2DWithRdkit(drawn, rdkit, false).molfile]) {
      const read = ocl.perceiveStereoCentersFromMolfile(tidy);
      expect(Object.fromEntries(Object.keys(drawing.letters).map(atom => [atom, read[Number(atom)]!.descriptor]))).toEqual(drawing.letters);
    }
  });

  it("reads a molfile kept from an opened file as it reads the drawing", async () => {
    for (const drawing of drawings) {
      const source = markMolecule(drawing);
      const text = moleculeToMolfileV2000(source, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents;
      const opened = createNativeMolfileMolecule(createPhase4Document("Marks"), { x: 300, y: 300 }, text, "molfile-v2000");
      expect(opened.structure).toBe(text);
      const graphless = { ...opened, atoms: [], bonds: [] };
      expect(analysisFacingStructure(graphless).structure).toBe(text);
      for (const kept of [opened.structure, analysisFacingStructure(graphless).structure, pluginFacingStructure(graphless).structure]) {
        expect((await smilesLetters(kept, source, drawing.letters)).letters).toEqual(drawing.letters);
        const read = ocl.perceiveStereoCentersFromMolfile(kept);
        expect(Object.keys(drawing.letters).map(atom => read[Number(atom)]!.descriptor)).toEqual(Object.values(drawing.letters));
        expect(inspectHydrogenNormalizedIdentity(rdkit, kept)).toEqual(inspectHydrogenNormalizedIdentity(rdkit, chemicalIdentityMolfile(source)));
      }
      expect(pluginFacingStructure(graphless).structure).toBe(readerMolfile(text));
    }
  });

  it("Spin 3D builds the drawn hand and commits it, whichever mark is listed last", async () => {
    for (const drawing of drawings) for (const reversed of [false, true]) {
      // Bonds this short are where the flatten also compares the drawn marks with the model by itself.
      const base = markMolecule(drawing, { scale: 2 });
      const molecule = reversed ? { ...base, bonds: [...base.bonds].reverse() } : base;
      const coords = (await ocl.oclConformerGenerator.generate3DConformer({ molfile: stereoPerceptionMolfile(molecule) }, { optimize: "auto", seed: 1 }))
        .mapping.coords3dByOriginalAtom;
      let committed = 0;
      for (let attempt = 0; attempt < 30 && committed === 0; attempt += 1) {
        const outcome = flattenSpunMolecule(documentWith(molecule), molecule.id, coords,
          quatToViewMatrix(quatFromAxisAngle([1, 2, 3], 0.3 + attempt * 0.1)), { perceiveStereo: ocl.perceiveStereoCentersFromMolfile });
        if (outcome.status !== "committed") continue;
        committed += 1;
        const flat = outcome.document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
        expect(rightClick(flat, drawing.letters)).toEqual(drawing.letters);
      }
      expect(committed, `${drawing.name} ${reversed}`).toBe(1);
    }
  }, 60_000);
});

describe("what is saved or copied keeps the drawing", () => {
  const marks = (bonds: readonly { fromAtomId: string; bondStyle?: string; display?: { bondStyle?: string } }[]) =>
    bonds.map(bond => bond.bondStyle ?? bond.display?.bondStyle).filter(style => style === "wedge" || style === "hashed").sort();

  it.each(drawings)("$name", async drawing => {
    const molecule = markMolecule(drawing);
    const document = documentWith(molecule);
    const before = structuredClone(document);
    const drawn = marks(molecule.bonds);
    const kekuleBondOrders = nativeBondOrderResolution(molecule.atoms, molecule.bonds).kekuleOrders;
    for (const flavor of ["v2000", "v3000"] as const) {
      const copied = (await copyAsMolfileForExport(document, flavor))!;
      expect(marks(parseMolfileGraph(copied).bonds)).toEqual(drawn);
      const written = moleculeToInteropMolfile(molecule, flavor, 20, { fromDocFrame: true, kekuleBondOrders }).contents;
      expect(copied).toBe(written);
    }
    const sdf = (await exportStructureListSdf(document)).contents;
    expect(sdf.slice(sdf.indexOf("\n"), sdf.indexOf("M  END")))
      .toBe((await copyAsMolfileForExport(document, "v2000"))!.split("M  END")[0]);
    for (const opened of [openChemDraftPayload(exportDocumentToCdxml(document).contents), importCdx(exportDocumentToCdx(document).bytes)]) {
      const reopened = opened.document!.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;
      expect(marks(reopened.bonds)).toEqual(drawn);
    }
    expect(document).toEqual(before);
  });
});
