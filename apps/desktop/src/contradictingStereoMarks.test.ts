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
  contradictingMarkDrawings, fourAround, markMolecule, swappedMarks, type MarkDrawing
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

  // The letters by hand: H behind, F, Cl and Br are seen as drawn (Br, Cl, F by rank).
  it.each([
    ["a cross bent past 45 degrees toward the marked bond", [270, 226, 314, 90], "R"],
    ["a cross bent past 45 degrees away from it", [270, 134, 46, 90], "S"],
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

describe("near a straight cross", () => {
  // Butan-2-ol with the OH up on a wedge, the H down on a hash and the carbons left and right. The InChI
  // program reads no stereo from the drawing, so a reader is given both marks and no letter turns over as a carbon bends. The readers then
  // answer as they do without the rule: right-click follows the H's mark; the SMILES carries no stereo with
  // the H straight down, and the OH mark's letter with the H 20 degrees off.
  const point = (degrees: number, x = 0): [number, number] =>
    [x + 1.5 * Math.cos(degrees * Math.PI / 180), 1.5 * Math.sin(degrees * Math.PI / 180)];
  it.each([0, 0.04, 0.2, 5, 12, -0.2, -5, -12])("carbons bent %s degrees", async bend => {
    for (const [left, right] of [[bend, bend], [bend, 0], [0, bend]] as const) for (const hydrogen of [270, 250, 290]) {
      const molecule = markMolecule({
        name: "butan-2-ol as a cross",
        atoms: [["C", 0, 0], ["C", ...point(180 - left)], ["C", ...point(right)], ["C", point(right)[0] + 1.5, point(right)[1]],
          ["O", ...point(90)], ["H", ...point(hydrogen)]],
        bonds: [[0, 1], [0, 2], [2, 3], [0, 4, "wedge"], [0, 5, "hashed"]],
        letters: {}
      });
      const drawn = moleculeToMolfileV2000(molecule, { fromDocFrame: true, kekuleBondOrders: new Map() }).contents;
      expect(readerMolfile(drawn)).toBe(drawn);
      expect(rightClick(molecule, { 0: "R" })).toEqual({ 0: "R" });
      const copied = await smilesLetters(liveStereoPerceptionMolfile(molecule).molfile, molecule, { 0: "R" });
      expect(copied.letters["0"]).toBe(hydrogen === 270 ? "?" : "S");
      // The app's InChI is made from RDKit's reading, so it says what the SMILES says.
      expect((await computeStructureIdentifiers(analysisFacingStructure(molecule).structure))!.inchi!.includes("/t")).toBe(hydrogen !== 270);
    }
  });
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
