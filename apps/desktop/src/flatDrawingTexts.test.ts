// What ChemDraft writes and hands on of a tilted molecule. A text that states the stereochemistry comes from the drawing
// before the tilt and says so. A file that holds only the picture says where other programs may read it differently.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChemDraftDocument, MoleculeObject } from "@chemdraft/chem-core";
import {
  TILTED_PICTURE_CODE, WRITTEN_BEFORE_TILT_CODE, chemicalIdentityMolfile, moleculeBeforeTilt, moleculeSmiles, nameStructure, nativeAnalysisMolfile
} from "@chemdraft/document-workflow-core";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import { documentSummary } from "./assistant/documentSummary";
import { getStructure } from "./assistant/tools/read";
import { testContext } from "./assistant/tools/testContext";
import { createDefaultExportDialogState, createDialogExportResult } from "./documentWindow/export/exportDialogResult";
import {
  analysisFacingStructure, copyAsMolfile, copyAsMolfileForExport, copyAsSmiles, normalizeCommittedDocument, validationFacingStructure
} from "./documentWorkflow";
import { inspectStructureOffThread } from "./depiction2d/identityClient";
import { prepareHandoffGraph } from "./plugins/handoffGraph";
import { buildPluginSelectionSnapshot, pluginFacingStructure, sameStereoGeometry } from "./plugins/selectionSnapshot";
import { loadStereoEngine, stereoReadoutLabel } from "./stereoReadout";
import { exportStructureListSdf, exportStructureListSmi } from "./structureListExport";
import { DRAWINGS, cdxmlPage, drawing, moleculeOf, moleculesOf, opened, pictureSmiles, tiltedTo } from "./testSupport/tiltDrawings";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
beforeAll(async () => { installRealRdkitModuleLoader(); await ensureRdkit(); });
afterAll(() => resetRdkitForTesting());

const norm = normalizeCommittedDocument;
const select = (document: ChemDraftDocument): ChemDraftDocument =>
  ({ ...document, selection: { pageId: document.pages[0]!.id, objectIds: moleculesOf(document).map(({ id }) => id) } });
/** A flat molecule beside one tilted by Y 120, whose picture reads as the mirror image. */
const flatPair = () => select(opened(cdxmlPage(DRAWINGS["no stereo"], DRAWINGS.wedge.replace(/ p="(\S+) /g, (_all, x: string) => ` p="${Number(x) + 100} `))));
const tiltedPair = () => select(norm(tiltedTo(flatPair(), 0, 120, 1)));
const alone = (document: ChemDraftDocument) => select({ ...document, pages: document.pages.map((page) => ({ ...page, objects: [moleculesOf(document)[1]!] })) });
const smilesOf = async (structure: string) => (await computeStructureIdentifiers(structure))!.smiles;
const WRITTEN = (number: number) => `Molecule ${number} is tilted; written from the drawing before the tilt.`;
const PICTURE = (number: number) => `Molecule ${number} is tilted, and this format keeps only the picture. Other programs may read R/S or E/Z differently at 1 place.`;
let means: string, shows: string;
beforeAll(async () => {
  means = await pictureSmiles(alone(flatPair()));
  shows = await pictureSmiles(alone(tiltedPair()));
  expect(means).not.toBe(shows);
});

describe("texts, from the drawing before the tilt", () => {
  it("SMILES: Copy As, the exported list and the SMILES field of an SDF", async () => {
    const warnings: string[] = [], document = tiltedPair();
    expect((await copyAsSmiles(document, warnings))!.split(".")).toContain(means);
    expect(warnings).toEqual([WRITTEN(2)]);
    const list = await exportStructureListSmi(document), sdf = await exportStructureListSdf(document);
    expect(list.contents).toContain(means);
    expect(sdf.contents).toContain(`> <SMILES>\n${means}\n`);
    for (const { warnings: said } of [list, sdf]) expect(said).toContainEqual(expect.objectContaining({ code: WRITTEN_BEFORE_TILT_CODE, severity: "info", message: WRITTEN(2) }));
  });

  it("a name, the analysis, Validate and the identity check of a write", async () => {
    const molecule = moleculesOf(tiltedPair())[1]!;
    const named = await nameStructure({ canonicalize: async (structure) => smilesOf(structure), readName: async () => ({ smiles: means }),
      name: vi.fn(async (smiles: string) => {
        expect(smiles).toBe(means);
        return { name: "a name", tier: "pin_verified" as const, isPin: true, opsin: "verified" as const, gateOutcome: "full_key_round_trip_verified", limitCode: null, stereoUnexpressed: false, source: "test" };
      }) } as Parameters<typeof nameStructure>[0], molecule);
    expect(named).toMatchObject({ status: "named", warnings: [{ code: "stereoLimitedEvidence", message: expect.stringContaining(WRITTEN(1)) as string }] });
    expect(await smilesOf(nativeAnalysisMolfile(molecule).contents)).toBe(means);
    expect(await smilesOf(analysisFacingStructure(molecule, tiltedPair()).structure)).toBe(means);
    expect(await smilesOf(validationFacingStructure(molecule).value)).toBe(means);
    expect(await smilesOf(chemicalIdentityMolfile(molecule))).toBe(means);
  });

  it("what plugins get, the NMR prediction among them: the drawing, its places and one line; a tilt is no change of stereochemistry", async () => {
    const flat = moleculesOf(flatPair())[1]!, molecule = moleculesOf(tiltedPair())[1]!;
    const facing = pluginFacingStructure(molecule);
    expect(await smilesOf(facing.structure)).toBe(means);
    expect(facing.structure).toBe(pluginFacingStructure(flat).structure);
    expect(sameStereoGeometry(flat, molecule)).toBe(true);
    const said = (document: ChemDraftDocument) => { const warnings: string[] = []; buildPluginSelectionSnapshot(document, warnings); return warnings; };
    expect(said(tiltedPair())).toEqual([WRITTEN(2)]);
    expect(said(flatPair())).toEqual([]);
    const handed = prepareHandoffGraph({ objectId: molecule.id } as Parameters<typeof prepareHandoffGraph>[0], alone(tiltedPair()));
    const before = prepareHandoffGraph({ objectId: flat.id } as Parameters<typeof prepareHandoffGraph>[0], alone(flatPair()));
    expect(handed).toEqual(before);
  });

  it("the assistant's summary and get_structure", async () => {
    const { context } = testContext(), document = tiltedPair(), molecule = moleculesOf(document)[1]!;
    const asked = { ...context, getDocument: () => document, getSelectionAtSend: () => [molecule.id], chemistry: { ...context.chemistry,
      inspectStructure: (format: "smiles" | "molfile", value: string) => inspectStructureOffThread(format, value) } } as typeof context;
    const entry = (await documentSummary(asked)).objects.find(({ id }) => id === molecule.id)!;
    expect(entry).toMatchObject({ smiles: means, warnings: [WRITTEN(2)] });
    for (const format of ["smiles", "molfile"] as const) {
      const { structure, warnings } = await getStructure(asked, { objectId: molecule.id, format });
      expect(await smilesOf(structure), format).toBe(means);
      expect(warnings, format).toEqual([WRITTEN(1)]);
    }
  }, 30_000);

  it("the R or S of the right-click menu", async () => {
    const engine = await loadStereoEngine(), flat = moleculesOf(flatPair())[1]!, molecule = moleculesOf(tiltedPair())[1]!;
    const label = (of: MoleculeObject) => stereoReadoutLabel({ molecule: of, atomId: of.atoms[0]!.id } as Parameters<typeof stereoReadoutLabel>[0], engine!);
    expect(label(flat)).toMatch(/[RS]/);
    expect(label(molecule)).toBe(label(flat));
  });
});

describe("files that keep only the picture", () => {
  const exported = async (document: ChemDraftDocument, format: "cdxml" | "cdx" | "sdf") =>
    createDialogExportResult(document, { ...createDefaultExportDialogState(document), format });

  it.each(["cdxml", "cdx", "sdf"] as const)("%s: one warning for the molecule that reads differently", async (format) => {
    const { warnings } = await exported(tiltedPair(), format);
    expect(warnings.filter(({ code }) => code === TILTED_PICTURE_CODE)).toEqual([{ code: TILTED_PICTURE_CODE, severity: "warning",
      objectId: moleculesOf(tiltedPair())[1]!.id, message: PICTURE(2) }]);
  });

  // Depth a file brought is written as xyz, which other programs read instead of the picture. A MOL file has no depth.
  it("a molecule with depth from a file is warned about in MOL and SDF, not in CDXML or CDX", async () => {
    const flat = alone(flatPair()), { id, atoms } = moleculeOf(flat);
    const deep = norm({ ...flat, pages: flat.pages.map((page) => ({ ...page, objects: page.objects.map((object) => object.id === id
      ? { ...object, atoms: atoms.map((atom, index) => ({ ...atom, z: index })) } as MoleculeObject : object) })) });
    const document = select(norm(tiltedTo(deep, 0, 120)));
    for (const format of ["cdxml", "cdx"] as const) {
      expect((await exported(document, format)).warnings.map(({ code }) => code), format).not.toContain(TILTED_PICTURE_CODE);
    }
    expect((await exported(document, "sdf")).warnings.map(({ code }) => code)).toContain(TILTED_PICTURE_CODE);
  });

  it("SVG says nothing: it is a picture", async () => {
    const { warnings } = await createDialogExportResult(tiltedPair(), { ...createDefaultExportDialogState(tiltedPair()), format: "svg" });
    expect(warnings.map(({ code }) => code)).not.toContain(TILTED_PICTURE_CODE);
  });

  it("Copy As MOL holds the picture, with the warning; the molfile that InChI is made from holds the drawing", async () => {
    const document = alone(tiltedPair()), warnings: string[] = [];
    const mol = await copyAsMolfileForExport(document, "v2000", warnings);
    expect(await smilesOf(mol!)).toBe(shows);
    expect(warnings).toEqual([PICTURE(1)]);
    expect(await smilesOf(copyAsMolfile(document, "v2000", [], { flatDrawings: true })!)).toBe(means);
  });

  it("a tilted picture is written at every angle: near edge-on it can read differently at each size, and is no loss of the export", async () => {
    for (const [x, y] of [[88.8, 0], [89.6, 0], [90, 0], [0, 89], [0, 90], [0, 90.4], [0, 91], [40, 88]] as const) {
      const document = select(norm(tiltedTo(drawing("wedge"), x, y)));
      expect(await copyAsMolfileForExport(document, "v2000"), `X ${x} Y ${y}`).toContain("V2000");
      expect((await exportStructureListSdf(document)).contents, `X ${x} Y ${y}`).toContain(await moleculeSmiles(moleculeOf(document), 0, [], computeStructureIdentifiers));
    }
  });
});

it("a molecule that was never tilted is written as it is drawn, with no line about a tilt", async () => {
  const document = flatPair(), warnings: string[] = [];
  expect((await copyAsSmiles(document, warnings))!.split(".")).toContain(means);
  await copyAsMolfileForExport(alone(document), "v2000", warnings);
  for (const format of ["cdxml", "cdx", "sdf", "smiles", "svg"] as const) {
    warnings.push(...(await createDialogExportResult(document, { ...createDefaultExportDialogState(document), format })).warnings.map(({ message }) => message));
  }
  expect(warnings.filter((message) => /tilt/i.test(message))).toEqual([]);
  for (const molecule of moleculesOf(document)) {
    expect(moleculeBeforeTilt(molecule)).toBe(molecule);
    expect(JSON.stringify(molecule)).not.toContain("flatDrawing");
  }
});
