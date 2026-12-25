import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { moleculeToMolfileV2000, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import type { RdkitJsMol } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { registerRdkitWasmLoader } from "./rdkitWasmLoader";
import { assertMolfileExportIdentity, moleculeToInteropMolfile } from "@chemdraft/document-workflow-core";
import { molfileCoordinateScale } from "@chemdraft/layout-engine";
import { parseMolfileGraph } from "@chemdraft/clipboard-adapter";
import {
  applyClipboardPastePayload,
  copyAsMolfile,
  copyAsMolfileForExport as copyAsMolfileFromWorkflow,
  createPhase4Document,
  insertNativeMolfileMolecule,
  copyAsSmiles,
  insertSmilesMoleculeGrid,
  normalizeCommittedDocument,
  openNativeDocument,
  type PastedStructureDepiction
} from "./documentWorkflow";
import { drawing, moleculeOf, tiltedTo } from "./testSupport/tiltDrawings";
import { copyAsMolfileForExport, exportStructureListSdf, exportStructureListSmi, readingOrderMolecules } from "./structureListExport";
import { preservedRadicalExportCases, radicalExportCases, readAtomStates } from "../../../packages/document-workflow-core/test/radicalExportFixtures";
import { chargeSeparationCases } from "../../../packages/document-workflow-core/test/chargeSeparationFixtures";

vi.mock("@chemdraft/rdkit-adapter/identifiers", () => ({ computeStructureIdentifiers: vi.fn() }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));

beforeEach(() => {
  vi.mocked(computeStructureIdentifiers).mockReset().mockResolvedValue(undefined);
  vi.mocked(registerRdkitWasmLoader).mockReset();
});

it.each(chargeSeparationCases)("retains the $name info note in desktop list exports", async ({ molecule }) => {
  const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
  installNodeRdkitModuleLoader();
  const real = await vi.importActual<typeof import("@chemdraft/rdkit-adapter/identifiers")>("@chemdraft/rdkit-adapter/identifiers");
  vi.mocked(computeStructureIdentifiers).mockImplementation(real.computeStructureIdentifiers);
  for (const exportList of [exportStructureListSmi, exportStructureListSdf]) {
    const result = await exportList(documentWith([molecule]));
    expect(result.contents).not.toBe("");
    expect(result.warnings).toEqual([expect.objectContaining({
      code: "export.smiles_charge_separated", severity: "info", objectId: molecule.id
    })]);
  }
});

describe.each(["engine", "fallback"])("radical list export with real RDKit: %s", (route) => {
  it.each(preservedRadicalExportCases)("SMI and SDF preserve supported atom states: $name", async (entry) => {
    const { molecule, states, smiles } = entry;
    const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
    installNodeRdkitModuleLoader();
    const real = await vi.importActual<typeof import("@chemdraft/rdkit-adapter/identifiers")>("@chemdraft/rdkit-adapter/identifiers");
    if (route === "engine") vi.mocked(computeStructureIdentifiers).mockImplementation(real.computeStructureIdentifiers);
    const document = documentWith([molecule]);
    const smi = await exportStructureListSmi(document);
    const sdf = await exportStructureListSdf(document);
    if (route === "fallback" && "fallbackNeedsEngine" in entry) {
      for (const result of [smi, sdf]) expect(result.warnings).toEqual([expect.objectContaining({
        code: "export.smiles_radical_loss",
        message: expect.stringContaining("cannot be reliably determined without the structure engine")
      })]);
    } else {
      expect(smi.warnings).toEqual([]);
      expect(sdf.warnings).toEqual([]);
    }
    const exportedSmiles = smi.contents.split("\t")[0]!;
    expect((await real.computeStructureIdentifiers(exportedSmiles))?.smiles).toBe(smiles);
    expect(await readAtomStates(exportedSmiles, true)).toEqual(states);
    expect(await readAtomStates(sdf.contents.split("> <SMILES>")[0]!, true)).toEqual(states);
  });

  it.each(radicalExportCases)("SMI and SDF preserve atom properties or warn: $name", async ({ molecule, states, loss }) => {
    const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
    installNodeRdkitModuleLoader();
    if (route === "engine") {
      const real = await vi.importActual<typeof import("@chemdraft/rdkit-adapter/identifiers")>("@chemdraft/rdkit-adapter/identifiers");
      vi.mocked(computeStructureIdentifiers).mockImplementation(real.computeStructureIdentifiers);
    }
    const document = documentWith([molecule]);
    const smi = await exportStructureListSmi(document);
    const smiles = smi.contents.split("\t")[0]!;
    const smilesStates = await readAtomStates(smiles);
    if (loss) expect(smi.warnings).toContainEqual(expect.objectContaining({ code: "export.smiles_radical_loss" }));
    else {
      expect(smi.warnings).toEqual([]);
      expect(smilesStates).toEqual(states);
    }
    const sdf = await exportStructureListSdf(document);
    const molfile = sdf.contents.split("> <SMILES>")[0]!;
    const radicalCount = molecule.atoms[0]!.markRadicals ?? 0;
    if (radicalCount > 2) {
      expect(sdf.warnings).toContainEqual(expect.objectContaining({
        code: "export.sdf_v2000_loss", message: expect.stringContaining(`${radicalCount} radical electrons`)
      }));
    } else if (molecule.atoms[0]!.element === "CH3") {
      expect(sdf.warnings).toContainEqual(expect.objectContaining({ code: "export.sdf_v2000_loss" }));
    } else if (molecule.atoms[0]!.element === "Zn") {
      // M RAD preserves zinc's electron count, but the associated SMILES cannot carry it.
      expect(await readAtomStates(molfile)).toEqual(states);
    } else if (molecule.atoms[0]!.element === "D" || molecule.atoms[0]!.element === "T") {
      await expect(readAtomStates(molfile)).rejects.toThrow("RDKit could not parse");
    } else if (molecule.atoms[0]!.labelLiteral) {
      // RDKit's explicit zero-valence reading takes precedence over M RAD here too.
      expect(await readAtomStates(molfile)).toEqual([{ ...states[0]!, radicals: 4 }]);
    } else if (!loss) {
      expect(await readAtomStates(molfile)).toEqual(states);
    }
    if (loss) expect(sdf.warnings).toContainEqual(expect.objectContaining({ code: "export.smiles_radical_loss" }));
  });
});

it("imports the unsupported-order fixture, guards type 8 in SDF, and refuses its SMILES before requesting atom states", async () => {
  const input = readFileSync(new URL("../../../packages/fixtures/molfile/unsupported-bond-order.mol", import.meta.url), "utf8");
  const document = insertNativeMolfileMolecule(createPhase4Document("Unknown bond fixture"), { x: 50, y: 50 }, input, "molfile-v2000");
  const molecule = document.pages[0].objects.find((object): object is MoleculeObject => object.type === "molecule")!;
  const id = molecule.bonds.find((bond) => bond.order === "unknown")!.id;
  const result = await exportStructureListSdf(document);
  expect(result.contents).toContain("  1  2  8  0");
  expect(parseMolfileGraph(result.contents).bonds.map((bond) => bond.order)).toEqual(["unknown", "single"]);
  expect(result.warnings).toEqual([
    expect.objectContaining({ code: "export.sdf_v2000_loss", message: `Bond ${id} has an unknown bond order; written as bond type 8 (any), which readers treat as a query bond with no chemical order.` }),
    expect.objectContaining({ code: "export.smiles_write_failed", message: `Cannot write SMILES: bond ${id} has an unknown bond order.` })
  ]);
  expect(result.contents).not.toContain("> <SMILES>");
  // The real export guard attempts both identifiers, then verifies the CTAB graph instead.
  expect(computeStructureIdentifiers).toHaveBeenCalledTimes(2);
  expect(vi.mocked(computeStructureIdentifiers).mock.calls.every(call => call[1] === undefined)).toBe(true);
});

function withQueryChain(molecule: MoleculeObject): MoleculeObject {
  const chainAtoms = Array.from({ length: 5 }, (_, index) => ({
    id: `chain-${index}`, element: "C", formalCharge: 0, x: 80 + 40 * index, y: 20
  }));
  const chainBonds = chainAtoms.slice(1).map((atom, index): MoleculeObject["bonds"][number] => ({
    id: `chain-bond-${index}`, fromAtomId: chainAtoms[index]!.id, toAtomId: atom.id,
    order: index === 0 ? "unknown" : "single"
  }));
  return { ...molecule, atoms: [...molecule.atoms, ...chainAtoms], bonds: [...molecule.bonds, ...chainBonds] };
}

function difluoroethene(size: number, isomer: "E" | "Z"): MoleculeObject {
  return {
    ...moleculeAt("difluoroethene", 0, 0),
    atoms: [
      { id: "f1", element: "F", formalCharge: 0, x: 0, y: size },
      { id: "c1", element: "C", formalCharge: 0, x: size, y: 0 },
      { id: "c2", element: "C", formalCharge: 0, x: 2 * size, y: 0 },
      { id: "f2", element: "F", formalCharge: 0, x: 3 * size, y: isomer === "E" ? -size : size }
    ],
    bonds: [
      { id: "left", fromAtomId: "f1", toAtomId: "c1", order: "single" },
      { id: "alkene", fromAtomId: "c1", toAtomId: "c2", order: "double" },
      { id: "right", fromAtomId: "c2", toAtomId: "f2", order: "single" }
    ]
  };
}

function pseudoasymmetricAlkene(methylSide: number): MoleculeObject {
  // The short C=C loses its assignment after scaling, while both mirrored tetrahedral
  // substituents have enough space for RDKit to retain their assignments.
  const atom = (id: string, element: string, x: number, y: number) => ({ id, element, formalCharge: 0, x, y });
  return {
    ...moleculeAt("pseudoasymmetric-alkene", 0, 0),
    atoms: [
      atom("c1", "C", 0, 0), atom("c2", "C", 0.32, 0),
      atom("me", "C", -0.32, methylSide * 0.32),
      atom("upper", "C", 18, 18), atom("lower", "C", 18, -18),
      atom("upper-f", "F", 58, 40), atom("upper-cl", "Cl", 18, 58),
      atom("lower-f", "F", 58, -40), atom("lower-cl", "Cl", 18, -58)
    ],
    bonds: [
      { id: "alkene", fromAtomId: "c1", toAtomId: "c2", order: "double" },
      { id: "methyl", fromAtomId: "c1", toAtomId: "me", order: "single" },
      { id: "upper-branch", fromAtomId: "c2", toAtomId: "upper", order: "single" },
      { id: "lower-branch", fromAtomId: "c2", toAtomId: "lower", order: "single" },
      { id: "upper-cf", fromAtomId: "upper", toAtomId: "upper-f", order: "single", display: { bondStyle: "wedge" } },
      { id: "upper-ccl", fromAtomId: "upper", toAtomId: "upper-cl", order: "single" },
      { id: "lower-cf", fromAtomId: "lower", toAtomId: "lower-f", order: "single", display: { bondStyle: "wedge" } },
      { id: "lower-ccl", fromAtomId: "lower", toAtomId: "lower-cl", order: "single" }
    ]
  };
}

async function molfileStereoTags(molfile: string): Promise<{
  CIP_atoms: [number, string][];
  CIP_bonds: [number, number, string][];
}> {
  const { ensureRdkit } = await import("@chemdraft/rdkit-adapter");
  const parsed = (await ensureRdkit()).get_mol(molfile)! as RdkitJsMol & { get_stereo_tags(): string };
  try {
    return JSON.parse(parsed.get_stereo_tags());
  } finally {
    parsed.delete();
  }
}

function difluoroetheneGeometry(molfile: string): number {
  // The fixture's C=C lies on a horizontal axis. The fluorines are on opposite sides for E.
  const [leftF, leftC, rightC, rightF] = parseMolfileGraph(molfile).atoms;
  return Math.sign((leftF!.y - leftC!.y) * (rightF!.y - rightC!.y));
}

async function useRealIdentifiers() {
  const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
  installNodeRdkitModuleLoader();
  const real = await vi.importActual<typeof import("@chemdraft/rdkit-adapter/identifiers")>("@chemdraft/rdkit-adapter/identifiers");
  vi.mocked(computeStructureIdentifiers).mockImplementation(real.computeStructureIdentifiers);
}

async function fluorinatedFragmentSmiles(molfile: string): Promise<string | undefined> {
  const { ensureRdkit } = await import("@chemdraft/rdkit-adapter");
  const rdkit = await ensureRdkit();
  // Canonical identifiers deliberately decline the whole query record. Inspect the reader's
  // actual output to prove that it did or did not assign stereo in the fluorinated fragment.
  const parsed = rdkit.get_mol(molfile)!;
  try {
    return parsed.get_smiles?.().split(".").find(fragment => fragment.includes("F"));
  } finally {
    parsed.delete();
  }
}

const stereoExportPaths = [
  { format: "SDF", flavor: "v2000", exportMolfile: async (document: ChemDraftDocument) => (await exportStructureListSdf(document)).contents },
  { format: "Copy As MOL V2000", flavor: "v2000", exportMolfile: (document: ChemDraftDocument) => copyAsMolfileForExport(document, "v2000") },
  { format: "Copy As MOL V3000", flavor: "v3000", exportMolfile: (document: ChemDraftDocument) => copyAsMolfileForExport(document, "v3000") }
] as const;

describe.each([
  { isomer: "E", geometry: -1, smiles: "F/C=C/F" },
  { isomer: "Z", geometry: 1, smiles: "F/C=C\\F" }
] as const)("$isomer alkene beside a disconnected query bond", ({ isomer, geometry, smiles }) => {
  it.each(stereoExportPaths)("$format refuses stereo loss when the alkene is scaled to 0.012", async ({ flavor, exportMolfile }) => {
    await useRealIdentifiers();
    const document = documentWith([withQueryChain(difluoroethene(0.32, isomer))]);
    const raw = copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" })!;
    expect(await fluorinatedFragmentSmiles(raw)).toBe(smiles);
    expect(await computeStructureIdentifiers(raw)).toBeUndefined();
    expect(await fluorinatedFragmentSmiles(copyAsMolfile(document, flavor)!)).toBe("FC=CF");
    await expect(exportMolfile(document)).rejects.toThrow("refused: exported coordinates would lose or change E/Z stereo at bond 2–3.");
  });

  it.each(stereoExportPaths)("$format exports a size-0.001 drawing whose source already has unspecified alkene stereo", async ({ flavor, exportMolfile }) => {
    await useRealIdentifiers();
    const document = documentWith([withQueryChain(difluoroethene(0.001, isomer))]);
    const raw = copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" })!;
    expect(await fluorinatedFragmentSmiles(raw)).toBe("FC=CF");
    expect(await fluorinatedFragmentSmiles((await exportMolfile(document))!)).toBe("FC=CF");
  });

  it("retains the isomer when its geometry survives scaling, with only the existing query bond warnings", async () => {
    await useRealIdentifiers();
    const alkene = difluoroethene(2, isomer);
    const result = await exportStructureListSdf(documentWith([withQueryChain(alkene)]));
    expect(difluoroetheneGeometry(result.contents)).toBe(geometry);
    expect(await computeStructureIdentifiers(result.contents)).toBeUndefined();
    expect(result.warnings.map(warning => warning.code)).toEqual(["export.sdf_v2000_loss", "export.smiles_write_failed"]);

    const alkeneResult = await exportStructureListSdf(documentWith([alkene]));
    expect((await computeStructureIdentifiers(alkeneResult.contents))?.smiles).toBe(smiles);
    expect(alkeneResult.warnings).toEqual([]);
  });
});

describe.each(stereoExportPaths)("$format fallback", ({ flavor, exportMolfile }) => {
  it.each([{ methylSide: 1, descriptor: "(e)" }, { methylSide: -1, descriptor: "(z)" }])(
    "refuses loss of the $descriptor pseudoasymmetric alkene isomer", async ({ methylSide, descriptor }) => {
      await useRealIdentifiers();
      const document = documentWith([withQueryChain(pseudoasymmetricAlkene(methylSide))]);
      const raw = copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" })!;
      const sourceStereo = await molfileStereoTags(raw);
      const scaledStereo = await molfileStereoTags(copyAsMolfile(document, flavor)!);
      expect(await computeStructureIdentifiers(raw)).toBeUndefined();
      expect(sourceStereo.CIP_bonds).toEqual([[0, 1, descriptor]]);
      expect(scaledStereo.CIP_atoms).toEqual(sourceStereo.CIP_atoms);
      expect(scaledStereo.CIP_bonds).toEqual([]);
      await expect(exportMolfile(document)).rejects.toThrow("refused: exported coordinates would lose or change E/Z stereo at bond 1–2.");
    }
  );

  it.each([
    { bondStyle: "wedge", smiles: "F[C@@H](Cl)Br" },
    { bondStyle: "hashed", smiles: "F[C@H](Cl)Br" }
  ] as const)("refuses tetrahedral stereo loss despite an unchanged $bondStyle", async ({ bondStyle, smiles }) => {
    await useRealIdentifiers();
    const size = 0.32;
    const molecule = withQueryChain({
      ...moleculeAt("tetrahedral", 0, 0),
      atoms: [
        { id: "c", element: "C", formalCharge: 0, x: 0, y: 0 },
        { id: "f", element: "F", formalCharge: 0, x: size, y: size },
        { id: "cl", element: "Cl", formalCharge: 0, x: -size, y: size },
        { id: "br", element: "Br", formalCharge: 0, x: 0, y: -size }
      ],
      bonds: [
        { id: "cf", fromAtomId: "c", toAtomId: "f", order: "single", display: { bondStyle } },
        { id: "ccl", fromAtomId: "c", toAtomId: "cl", order: "single" },
        { id: "cbr", fromAtomId: "c", toAtomId: "br", order: "single" }
      ]
    });
    const document = documentWith([molecule]);
    const raw = copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" })!;
    expect(await fluorinatedFragmentSmiles(raw)).toBe(smiles);
    expect(await computeStructureIdentifiers(raw)).toBeUndefined();
    expect(await fluorinatedFragmentSmiles(copyAsMolfile(document, flavor)!)).toBe("FC(Cl)Br");
    await expect(exportMolfile(document)).rejects.toThrow("refused: exported coordinates would lose or change tetrahedral stereo at atom 1.");
  });

  it("exports an intact E isomer at size 1.001 despite rounding", async () => {
    await useRealIdentifiers();
    const document = documentWith([withQueryChain(difluoroethene(1.001, "E"))]);
    const raw = copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" })!;
    expect(await fluorinatedFragmentSmiles(raw)).toBe("F/C=C/F");
    expect(await fluorinatedFragmentSmiles((await exportMolfile(document))!)).toBe("F/C=C/F");
  });

  it("exports fluoroketene when rounding tilts its non-stereogenic C=C=O axis", async () => {
    await useRealIdentifiers();
    const ketene = difluoroethene(2, "E");
    ketene.atoms[2]!.y = 0.1234;
    Object.assign(ketene.atoms[3]!, { element: "O", y: 0.2468 });
    ketene.bonds[2]!.order = "double";
    const document = documentWith([withQueryChain(ketene)]);
    const raw = copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" })!;
    expect(await fluorinatedFragmentSmiles(raw)).toBe("O=C=CF");
    expect(await fluorinatedFragmentSmiles((await exportMolfile(document))!)).toBe("O=C=CF");
  });

  it("keeps the source coordinates if scaling would assign previously unspecified stereo", async () => {
    await useRealIdentifiers();
    const molecule = withQueryChain(difluoroethene(0.001, "E"));
    molecule.atoms.slice(4).forEach((atom, index) => {
      atom.x = 0.02 + index * 0.002;
      atom.y = 0.02;
    });
    const document = documentWith([molecule]);
    const raw = copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" })!;
    expect(await fluorinatedFragmentSmiles(raw)).toBe("FC=CF");
    expect(await fluorinatedFragmentSmiles(copyAsMolfile(document, flavor)!)).toBe("F/C=C/F");
    expect(parseMolfileGraph((await exportMolfile(document))!)).toEqual(parseMolfileGraph(raw));
  });
});

it.each(["v2000", "v3000"] as const)("keeps the source %s Copy As coordinates when stereo readback is unavailable", async flavor => {
  await useRealIdentifiers();
  const { resetRdkitForTesting } = await import("@chemdraft/rdkit-adapter");
  const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
  const document = documentWith([withQueryChain(difluoroethene(0.3217, "E"))]);
  const raw = copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" })!;
  const scaled = copyAsMolfile(document, flavor)!;
  expect(await fluorinatedFragmentSmiles(raw)).toBe("F/C=C/F");
  expect(await fluorinatedFragmentSmiles(scaled)).toBe("FC=CF");
  expect(await computeStructureIdentifiers(raw)).toBeUndefined();
  await expect.soft(copyAsMolfileFromWorkflow(document, flavor)).rejects.toThrow("would lose or change E/Z stereo");
  await expect.soft(assertMolfileExportIdentity(raw, scaled, computeStructureIdentifiers, "Copy As MOL"))
    .rejects.toThrow("no molfile stereo reader is available");
  resetRdkitForTesting();
  try {
    const warnings: string[] = [];
    expect(await copyAsMolfileFromWorkflow(document, flavor, warnings)).toBe(raw);
    expect(warnings).toContainEqual(expect.stringContaining("kept the drawing coordinates"));
  } finally {
    installNodeRdkitModuleLoader();
  }
});

it("preserves the source CTAB coordinates with a warning when the stereo reader is unavailable", async () => {
  await useRealIdentifiers();
  const { resetRdkitForTesting } = await import("@chemdraft/rdkit-adapter");
  const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
  const document = documentWith([withQueryChain(difluoroethene(0.32, "E"))]);
  resetRdkitForTesting();
  try {
    const sdf = await exportStructureListSdf(document);
    const source = copyAsMolfile(document, "v2000", [], { coordinateUnits: "raw" })!;
    expect(parseMolfileGraph(sdf.contents)).toEqual(parseMolfileGraph(source));
    expect(sdf.warnings).toContainEqual(expect.objectContaining({ code: "export.mol_stereo_unverified", severity: "warning" }));
    for (const flavor of ["v2000", "v3000"] as const) {
      const warnings: string[] = [];
      expect(await copyAsMolfileForExport(document, flavor, warnings))
        .toBe(copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" }));
      expect(warnings).toContainEqual(expect.stringContaining("kept the drawing coordinates"));
    }
  } finally {
    installNodeRdkitModuleLoader();
  }
});

it.each(["v2000", "v3000"] as const)("a tilted molecule in the %s copy leaves the drawing-coordinate fallback of the others on", async flavor => {
  await useRealIdentifiers();
  const { resetRdkitForTesting } = await import("@chemdraft/rdkit-adapter");
  const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
  const tilted = moleculeOf(normalizeCommittedDocument(tiltedTo(drawing("wedge"), 0, 120)));
  const document = documentWith([withQueryChain(difluoroethene(0.32, "E")), tilted]);
  resetRdkitForTesting();
  try {
    const warnings: string[] = [];
    expect(await copyAsMolfileForExport(document, flavor, warnings)).toBe(copyAsMolfile(document, flavor, [], { coordinateUnits: "raw" }));
    expect(warnings).toContainEqual(expect.stringContaining("kept the drawing coordinates"));
  } finally {
    installNodeRdkitModuleLoader();
  }
});

function moleculeAt(id: string, x: number, y: number, width = 100, height = 100): MoleculeObject {
  return {
    id, type: "molecule", x, y, width, height, rotation: 0, style: {},
    structureFormat: "smiles", structure: "CC",
    atoms: [
      { id: "a1", element: "C", x, y, formalCharge: 0 },
      { id: "a2", element: "C", x: x + width, y: y + height, formalCharge: 0 }
    ],
    bonds: [{ id: "b1", fromAtomId: "a1", toAtomId: "a2", order: "single" }],
    superatoms: [], rGroups: []
  };
}

function documentWith(molecules: MoleculeObject[], selectedIds: string[] = []): ChemDraftDocument {
  const document = createPhase4Document("Document title is not a molecule name");
  return {
    ...document,
    pages: [{ ...document.pages[0], objects: molecules }],
    selection: { ...document.selection, objectIds: selectedIds }
  };
}

function pastedGrid() {
  const entries = [11, 7, 9, 8, 10, 6].map((atomCount) => {
    const depiction: PastedStructureDepiction = {
      atoms: Array.from({ length: atomCount }, (_, index) => ({
        element: "C", x: index * 1.5, y: index * 1.5, charge: 0
      })),
      bonds: Array.from({ length: atomCount - 1 }, (_, index) => ({
        from: index, to: index + 1, order: "single", wedge: null
      }))
    };
    return { smiles: "C".repeat(atomCount), depiction };
  });
  const result = insertSmilesMoleculeGrid(createPhase4Document("Grid"), { x: 24, y: 24 }, entries);
  expect(result).toMatchObject({ columns: 3, rows: 2 });
  // Storage/z-order and selection order must not determine export order.
  const document: ChemDraftDocument = {
    ...result.document,
    pages: [{ ...result.document.pages[0], objects: [...result.document.pages[0].objects].reverse() }],
    selection: { ...result.document.selection, objectIds: [...result.objectIds].reverse() }
  };
  return { document, entries, objectIds: result.objectIds };
}

describe("readingOrderMolecules", () => {
  it("keeps a slightly lower, far-left molecule in its neighbours' row", () => {
    const left = moleculeAt("left", 0, 20);
    const middle = moleculeAt("middle", 300, 0);
    const right = moleculeAt("right", 600, 10);
    const lowerLeft = moleculeAt("lowerLeft", 0, 200);
    const lowerRight = moleculeAt("lowerRight", 600, 200);
    const input = [lowerRight, right, middle, lowerLeft, left];
    const before = structuredClone(input);
    expect(readingOrderMolecules(input)).toEqual([left, middle, right, lowerLeft, lowerRight]);
    expect(input).toEqual(before);
  });

  it("uses centres rather than top/left edges and the median rather than an outlier height", () => {
    const tall = moleculeAt("tall", 20, -440, 40, 1000); // centre (40, 60)
    const wide = moleculeAt("wide", 0, 0, 400, 100); // centre (200, 50)
    const right = moleculeAt("right", 300, 0);
    const nextRow = moleculeAt("next", 0, 100);
    expect(readingOrderMolecules([nextRow, right, wide, tall])).toEqual([tall, wide, right, nextRow]);
  });

  it("averages the middle heights for an even count and uses a strict half-height threshold", () => {
    const top = moleculeAt("top", 500, 0, 100, 80); // centre y = 40
    const left = moleculeAt("left", 0, 29, 100, 120); // centre y = 89; median height = 100
    expect(readingOrderMolecules([top, left])).toEqual([left, top]);
    expect(readingOrderMolecules([top, { ...left, y: 30 }]).map((molecule) => molecule.id)).toEqual(["top", "left"]);
  });

  it("does not chain small offsets across row bands", () => {
    const top = moleculeAt("top", 500, 0);
    const near = moleculeAt("near", 200, 40);
    const lower = moleculeAt("lower", 0, 80);
    expect(readingOrderMolecules([lower, near, top])).toEqual([near, top, lower]);
  });

  it("handles empty lists and zero-height molecules in aligned rows", () => {
    const left = moleculeAt("left", 0, 10, 100, 0);
    const right = moleculeAt("right", 200, 10, 100, 0);
    const below = moleculeAt("below", 0, 11, 100, 0);
    expect(readingOrderMolecules([])).toEqual([]);
    expect(readingOrderMolecules([left])).toEqual([left]);
    expect(readingOrderMolecules([below, right, left])).toEqual([left, right, below]);
  });
});

const exportListCases = [
  { format: "SDF", exportList: exportStructureListSdf },
  { format: "SMI", exportList: exportStructureListSmi }
];

// Wiring-only engine stub for moleculeAt's two-carbon graph; real engine tests above verify
// the actual returned SMILES and state correspondence rather than these sentinel strings.
function mockEthaneIdentifiers(smiles: string) {
  return { smiles, smilesAtomOrder: [0, 1], smilesAtomStates: [0, 1].map(() => ({
    element: "C", formalCharge: 0, isotope: 0, nRad: 0, hydrogenCount: 3
  })) };
}

describe("structure list export", () => {
  it.each(exportListCases)("uses RDKit SMILES from the current wedged graph ($format)", async ({ format, exportList }) => {
    const molecule = moleculeAt("stereo", 20, 30);
    molecule.bonds[0].display = { bondStyle: "wedge" };
    const other = moleculeAt("other", 220, 30);
    const document = documentWith([other, molecule]);
    const before = structuredClone(document);
    const smiles = ["C[C@H](F)Cl", "F/C=C/F"];
    vi.mocked(computeStructureIdentifiers).mockImplementation(async (_contents, options) => {
      // Sentinel SMILES test property wiring only; let the real guard compare the CTABs.
      return options?.includeAtomStates ? mockEthaneIdentifiers(smiles.shift()!) : undefined;
    });

    const result = await exportList(document);
    expect(result.contents).toContain("C[C@H](F)Cl");
    expect(result.contents).toContain("F/C=C/F");
    expect(result.warnings).toEqual([]);
    expect(registerRdkitWasmLoader).toHaveBeenCalledOnce();
    expect(computeStructureIdentifiers).toHaveBeenCalledTimes(format === "SDF" ? 6 : 2);
    const propertyCalls = vi.mocked(computeStructureIdentifiers).mock.calls.filter(call => call[1]?.includeAtomStates);
    expect(propertyCalls).toHaveLength(2);
    expect(propertyCalls[0]).toEqual([(format === "SDF"
      ? moleculeToInteropMolfile(molecule, "v2000", 22, { kekuleBondOrders: new Map(), fromDocFrame: true })
      : moleculeToMolfileV2000(molecule, { kekuleBondOrders: new Map(), fromDocFrame: true })).contents, { includeAtomStates: true }]);
    expect(propertyCalls[1]).toEqual([(format === "SDF"
      ? moleculeToInteropMolfile(other, "v2000", 22, { kekuleBondOrders: new Map(), fromDocFrame: true })
      : moleculeToMolfileV2000(other, { kekuleBondOrders: new Map(), fromDocFrame: true })).contents, { includeAtomStates: true }]);
    expect(document).toEqual(before);
  });

  it.each(exportListCases)("warns only for wedge/hashed molecules when RDKit cannot supply SMILES ($format)", async ({ exportList }) => {
    const plain = moleculeAt("plain", 0, 0);
    const wedge = { ...moleculeAt("wedge", 200, 0), structureFormat: "unknown" as const };
    wedge.bonds[0].display = { bondStyle: "wedge" };
    const hashed = moleculeAt("hashed", 400, 0);
    hashed.bonds[0].display = { bondStyle: "hashed" };
    const document = documentWith([hashed, wedge, plain]);

    for (const failure of ["missing-smiles", "unparseable", "engine-error", "loader-error"] as const) {
      vi.mocked(registerRdkitWasmLoader).mockReset();
      vi.mocked(computeStructureIdentifiers).mockReset().mockResolvedValue(
        failure === "missing-smiles" ? {} : undefined
      );
      if (failure === "engine-error") {
        vi.mocked(computeStructureIdentifiers).mockRejectedValue(new Error("WASM unavailable"));
      } else if (failure === "loader-error") {
        vi.mocked(registerRdkitWasmLoader).mockImplementation(() => { throw new Error("Loader unavailable"); });
      }

      const result = await exportList(document);
      expect(result.warnings).toEqual([wedge, hashed].map((molecule, index) => ({
        code: "export.smiles_stereo_dropped",
        message: `Stereochemistry could not be written to SMILES for molecule ${index + 2}; the structure engine was unavailable.`,
        severity: "warning",
        objectId: molecule.id
      })));
      if (result.format === "smiles") {
        expect(result.contents).toBe("CC\t1\nCC\t2\nCC\t3\n");
      } else {
        expect([...result.contents.matchAll(/> <SMILES>\n([^\n]+)/g)].map((match) => match[1])).toEqual(["CC", "CC", "CC"]);
      }
      if (failure === "loader-error") expect(computeStructureIdentifiers).not.toHaveBeenCalled();
    }
  });

  it.each([true, false])("exports six pasted grid molecules in paste order (selection: %s)", async (selected) => {
    const { document, entries } = pastedGrid();
    if (!selected) document.selection.objectIds = [];
    const before = structuredClone(document);
    const sdf = await exportStructureListSdf(document, {});
    const smi = await exportStructureListSmi(document);
    expect(sdf).toMatchObject({
      format: "sdf", kind: "text", extension: "sdf", mimeType: "chemical/x-mdl-sdfile", warnings: []
    });
    const records = sdf.contents.split("$$$$\n");
    expect(records.pop()).toBe("");
    expect(records).toHaveLength(6);
    records.forEach((record, index) => {
      expect(record.split("\n")[0]).toBe(`ChemDraft molecule ${index + 1}`);
      expect(record).toContain(`M  END\n> <SMILES>\n${entries[index].smiles}\n\n> <Index>\n${index + 1}\n\n`);
      expect(record).not.toContain("> <Name>");
      const graph = parseMolfileGraph(record.slice(0, record.indexOf("> <SMILES>")));
      expect(graph.atoms).toHaveLength(entries[index].depiction.atoms.length);
      expect(graph.bonds).toHaveLength(entries[index].depiction.bonds.length);
    });
    expect(smi).toEqual({
      format: "smiles", kind: "text", extension: "smi", mimeType: "chemical/x-daylight-smiles", warnings: [],
      contents: entries.map((entry, index) => `${entry.smiles}\t${index + 1}\n`).join("")
    });
    expect(smi.contents.trimEnd().split("\n")).toHaveLength(6);
    expect(smi.contents).not.toContain(".");
    expect(document).toEqual(before);
  });

  it("exports only selected molecules, numbered in reading order from one", async () => {
    const { document, entries, objectIds } = pastedGrid();
    document.selection.objectIds = [objectIds[4], objectIds[1]];
    expect((await exportStructureListSmi(document)).contents).toBe(`${entries[1].smiles}\t1\n${entries[4].smiles}\t2\n`);
    const sdf = (await exportStructureListSdf(document)).contents;
    expect(sdf.match(/^\$\$\$\$$/gm)).toHaveLength(2);
    expect([...sdf.matchAll(/> <SMILES>\n([^\n]+)/g)].map((match) => match[1])).toEqual([entries[1].smiles, entries[4].smiles]);
    expect([...sdf.matchAll(/> <Index>\n(\d+)/g)].map((match) => match[1])).toEqual(["1", "2"]);
  });

  it("does not fall back to the page for selections without editable molecules", async () => {
    const editable = moleculeAt("editable", 0, 0);
    const opaque = { ...moleculeAt("opaque", 200, 0), atoms: [], bonds: [] };
    const document = documentWith([editable, opaque]);
    const text = {
      id: "text", type: "text" as const, x: 0, y: 300, width: 100, height: 20,
      rotation: 0, style: {}, text: "Annotation", spans: []
    };
    document.pages[0].objects.push(text);
    for (const objectIds of [[text.id], [opaque.id], ["missing"]]) {
      document.selection.objectIds = objectIds;
      expect((await exportStructureListSmi(document)).contents).toBe("");
      expect((await exportStructureListSdf(document)).contents).toBe("");
    }
    document.selection.objectIds = [];
    expect((await exportStructureListSmi(document)).contents).toBe("CC\t1\n");
    expect((await exportStructureListSdf(document)).contents.match(/^\$\$\$\$$/gm)).toHaveLength(1);
  });

  it("falls back to stored SMILES and the native graph when the engine returns no identifiers", async () => {
    const stored = { ...moleculeAt("stored", 0, 0), structure: "C(C)" };
    const native = { ...moleculeAt("native", 200, 0), structureFormat: "unknown" as const, structure: "stale" };
    native.atoms[1].element = "O";
    const document = documentWith([native, stored]);
    expect((await exportStructureListSmi(document)).contents).toBe("C(C)\t1\nCO\t2\n");
    expect([...(await exportStructureListSdf(document)).contents.matchAll(/> <SMILES>\n([^\n]+)/g)].map((match) => match[1])).toEqual(["C(C)", "CO"]);
  });

  it("uses a nonempty source molfile title as the name and omits names for blank titles", async () => {
    const named = { ...moleculeAt("named", 0, 0), structureFormat: "molfile-v2000" as const };
    named.structure = `  Ethane\tstandard  ${moleculeToMolfileV2000(named, { kekuleBondOrders: new Map() }).contents}`.replace(/\n/g, "\r\n");
    const unnamed = { ...moleculeAt("unnamed", 200, 0), structureFormat: "molfile-v2000" as const };
    unnamed.structure = ` \t ${moleculeToMolfileV2000(unnamed, { kekuleBondOrders: new Map() }).contents}`;
    const document = documentWith([unnamed, named]);
    expect((await exportStructureListSmi(document)).contents).toBe("CC\tEthane standard\nCC\t2\n");
    const records = (await exportStructureListSdf(document)).contents.split("$$$$\n");
    expect(records[0]).toMatch(/^Ethane standard\n/);
    expect(records[0]).toContain("> <Name>\nEthane standard\n\n");
    expect(records[1]).toMatch(/^ChemDraft molecule 2\n/);
    expect(records[1]).not.toContain("> <Name>");
  });

  it("normalizes V2000 document-frame coordinates while preserving charges and wedge flags", async () => {
    const molecule = moleculeAt("stereo", 20, 30);
    molecule.atoms[1].element = "N";
    molecule.atoms[1].formalCharge = 1;
    molecule.bonds[0].display = { bondStyle: "wedge" };
    const sdf = (await exportStructureListSdf(documentWith([molecule]))).contents;
    const graph = parseMolfileGraph(sdf.slice(0, sdf.indexOf("> <SMILES>")));
    expect(graph.atoms.map((atom) => ({ x: atom.x, y: atom.y, charge: atom.formalCharge }))).toEqual([
      { x: 0.2121, y: -0.3182, charge: 0 }, { x: 1.2728, y: -1.3789, charge: 1 }
    ]);
    expect(graph.bonds[0].bondStyle).toBe("wedge");
  });

  it("surfaces molfile writer and native SMILES losses with the molecule id", async () => {
    const molecule = { ...moleculeAt("lossy", 0, 0), structureFormat: "unknown" as const };
    molecule.atoms[1].element = "Ph";
    molecule.bonds[0].display = { bondStyle: "dashed" };
    const writerWarnings: string[] = [];
    moleculeToMolfileV2000(molecule, { kekuleBondOrders: new Map(), fromDocFrame: true, warnings: writerWarnings }).contents;
    expect(writerWarnings).toHaveLength(2);
    const document = documentWith([molecule]);
    const result = await exportStructureListSdf(document);
    for (const message of writerWarnings) {
      expect(result.warnings).toContainEqual({
        code: message.startsWith('Atom label "Ph"') ? "export.smiles_atom_label" : "export.sdf_v2000_loss",
        message, severity: "warning", objectId: molecule.id
      });
    }
    const smi = await exportStructureListSmi(document);
    expect(smi.contents).toBe("C[*]\t1\n");
    expect(smi.warnings.map((warning) => warning.code)).toEqual(["export.invalid_structure", "export.smiles_dative_bond", "export.smiles_atom_label"]);
    expect(smi.warnings.every((warning) => warning.objectId === molecule.id)).toBe(true);
  });

  it("reports an unknown-order bond per item and continues the list export", async () => {
    const molecule = { ...moleculeAt("unknown-bond", 0, 0), structureFormat: "unknown" as const };
    molecule.bonds[0].order = "unknown";
    const valid = moleculeAt("valid", 200, 0);
    const document = documentWith([molecule, valid]);
    const expectedWarning = {
      code: "export.smiles_write_failed",
      message: "Cannot write SMILES: bond b1 has an unknown bond order.",
      severity: "error",
      objectId: molecule.id
    };
    const smi = await exportStructureListSmi(document);
    expect(smi.contents).toBe("CC\t2\n");
    expect(smi.warnings).toEqual([expectedWarning]);

    const sdf = await exportStructureListSdf(document);
    expect(sdf.warnings).toEqual([
      expect.objectContaining({ code: "export.sdf_v2000_loss", objectId: molecule.id, message: expect.stringContaining("bond type 8 (any)") }),
      expectedWarning
    ]);
    expect(sdf.contents.match(/^\$\$\$\$$/gm)).toHaveLength(2);
    expect(sdf.contents).toContain("> <Index>\n1\n");
    expect([...sdf.contents.matchAll(/> <SMILES>\n([^\n]+)/g)].map((match) => match[1])).toEqual(["CC"]);
    expect(sdf.contents).toContain("> <Index>\n2\n");
  });

  it("reports an unresolvable aromatic system on both export routes", async () => {
    const molecule = { ...moleculeAt("odd-aromatic", 0, 0), structureFormat: "unknown" as const };
    // Raw type-4 input: never manufacture this import fixture through the MOL writer under test.
    const raw = `Unresolved five-ring
  ChemDraft test

  5  5  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   10.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   20.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   30.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   40.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  4  0  0  0  0
  2  3  4  0  0  0  0
  3  4  4  0  0  0  0
  4  5  4  0  0  0  0
  5  1  4  0  0  0  0
M  END
`;
    const graph = parseMolfileGraph(raw);
    molecule.atoms = graph.atoms;
    molecule.bonds = graph.bonds;
    const document = documentWith([molecule]);
    const native = await exportStructureListSmi(document);
    expect(native.warnings.map((warning) => warning.code)).toEqual([...Array(5).fill("export.invalid_structure"), "export.smiles_bond_order"]);
    expect(native.warnings[5].message).toContain("5 aromatic bonds could not be resolved");
    // Type 4 now stays truthful; unresolved interpretation still has to be disclosed.
    vi.mocked(computeStructureIdentifiers).mockResolvedValueOnce({ smiles: "c1cccc1",
      smilesAtomOrder: [0, 1, 2, 3, 4],
      smilesAtomStates: Array.from({ length: 5 }, () => ({
        element: "C", formalCharge: 0, isotope: 0, nRad: 0, hydrogenCount: 2
      }))
    });
    const engine = await exportStructureListSmi(document);
    expect(engine.warnings).toEqual([
      ...Array.from({ length: 5 }, (_, index) => expect.objectContaining({
        code: "export.invalid_structure", message: `C${index + 1}: its aromatic bonds don't resolve into single and double bonds.`
      })), expect.objectContaining({
      code: "export.smiles_v2000_loss", objectId: molecule.id,
      message: expect.stringContaining("no resolved Kekulé order; the structure engine interpreted them for SMILES")
    })]);
  });

  it("gives a typed atom on an aromatic ring its Kekulé valence and warns about inferred radicals", async () => {
    const ids = ["a0", "a1", "a2", "a3", "a4", "a5"];
    const molecule: MoleculeObject = {
      ...moleculeAt("benzene", 0, 0),
      atoms: ids.map((id, index) => ({
        id,
        element: "C",
        x: Math.cos((index / 6) * 2 * Math.PI) * 50,
        y: Math.sin((index / 6) * 2 * Math.PI) * 50,
        formalCharge: 0,
        ...(index === 0 ? { labelLiteral: true } : {})
      })),
      bonds: ids.map((id, index) => ({
        id: `b${index}`, fromAtomId: id, toAtomId: ids[(index + 1) % 6], order: "aromatic" as const
      }))
    };
    const result = await exportStructureListSdf(documentWith([molecule]));
    expect(result.warnings).toEqual([expect.objectContaining({
      code: "export.smiles_radical_loss",
      message: "Atom a0 (C) is drawn with 0 radical electrons; SMILES would imply 1 radical electron with its hydrogen count and formal charge."
    })]);
    const lines = result.contents.split(/\r?\n/);
    const countsLineIndex = lines.findIndex((line) => /V2000$/.test(line));
    // Each benzene carbon takes one single and one double bond in the Kekulé structure it resolves
    // to (sum 3); before molfile-writer callers passed kekuleBondOrders, the typed atom's aromatic
    // bonds had no resolved order and its valence field was omitted with a warning instead.
    expect(lines[countsLineIndex + 1].slice(48, 51)).toBe("  3");
  });

  it("returns an empty text result for an empty page", async () => {
    const document = createPhase4Document("Empty");
    expect(await exportStructureListSdf(document)).toMatchObject({ contents: "", warnings: [] });
    expect(await exportStructureListSmi(document)).toMatchObject({ contents: "", warnings: [] });
  });

  it("propagates V2000 size failures rather than omitting an oversized record", async () => {
    const molecule = moleculeAt("large", 0, 0);
    molecule.atoms = Array.from({ length: 1000 }, (_, index) => ({
      id: `a${index}`, element: "C", x: index, y: 0, formalCharge: 0
    }));
    molecule.bonds = [];
    await expect(exportStructureListSdf(documentWith([molecule]))).rejects.toThrow("V2000 supports at most 999 atoms");
  });
});

describe("SMILES export review regressions", () => {
  it("spells a condensed label in the molfile sent to the SMILES engine", async () => {
    const molecule = moleculeAt("condensed", 0, 0);
    molecule.atoms[1].element = "NH2";
    vi.mocked(computeStructureIdentifiers).mockImplementation(async (molfile) => {
      const graph = parseMolfileGraph(molfile);
      expect(graph?.atoms.map((atom) => atom.element)).toEqual(["C", "N"]);
      return { smiles: "CN", smilesAtomOrder: [0, 1], smilesAtomStates: [
        { element: "C", formalCharge: 0, isotope: 0, nRad: 0, hydrogenCount: 3 },
        { element: "N", formalCharge: 0, isotope: 0, nRad: 0, hydrogenCount: 2 }
      ] };
    });
    const result = await exportStructureListSmi(documentWith([molecule]));
    expect(result.contents).toBe("CN\t1\n");
    expect(result.warnings).toEqual([]);
  });

  it.each(exportListCases)("warns for substituted double-bond stereo in native fallback ($format)", async ({ exportList }) => {
    const molecule = moleculeAt("alkene", 0, 0);
    molecule.atoms = ["F", "C", "C", "F"].map((element, index) => ({
      id: `a${index}`, element, x: index * 30, y: index === 0 ? -30 : index === 3 ? 30 : 0, formalCharge: 0
    }));
    molecule.bonds = ["single", "double", "single"].map((order, index) => ({
      id: `b${index}`, fromAtomId: `a${index}`, toAtomId: `a${index + 1}`, order: order as "single" | "double"
    }));
    molecule.structureFormat = "unknown";
    molecule.structure = "";
    const result = await exportList(documentWith([molecule]));
    expect(result.contents).toContain("FC=CF");
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "export.smiles_stereo_dropped", objectId: molecule.id }));
    molecule.atoms[0].element = "H";
    expect((await exportList(documentWith([molecule]))).warnings).toEqual([]);
  });

  it("does not call a dashed double bond dative when copying SMILES", async () => {
    const molecule = moleculeAt("carbonyl", 0, 0);
    molecule.atoms[1].element = "O";
    molecule.bonds[0] = { ...molecule.bonds[0], order: "double", display: { bondStyle: "dashed" } };
    molecule.structureFormat = "unknown";
    const warnings: string[] = [];
    expect(await copyAsSmiles(documentWith([molecule]), warnings)).toBe("C=O");
    expect(warnings).toEqual([]);
  });

  it("uses the RDKit stereo SMILES for Copy As and warns when it must fall back", async () => {
    const molecule = moleculeAt("wedged", 0, 0);
    molecule.bonds[0].display = { bondStyle: "wedge" };
    const document = documentWith([molecule]);
    vi.mocked(computeStructureIdentifiers).mockResolvedValue(mockEthaneIdentifiers("C[C@H](F)Cl"));
    const warnings: string[] = [];
    expect(await copyAsSmiles(document, warnings)).toBe("C[C@H](F)Cl");
    expect(warnings).toEqual([]);
    vi.mocked(computeStructureIdentifiers).mockRejectedValue(new Error("WASM unavailable"));
    expect(await copyAsSmiles(document, warnings)).toBe("CC");
    expect(warnings).toEqual([expect.stringContaining("Stereochemistry could not be written")]);
  });

  it("exports a literal singly bonded N without adding hydrogen through real RDKit", async () => {
    const { installRealRdkitModuleLoader } = await import("../../../packages/rdkit-adapter/src/testing");
    const { ensureRdkit, resetRdkitForTesting } = await import("../../../packages/rdkit-adapter/src/conformer");
    const real = await vi.importActual<typeof import("@chemdraft/rdkit-adapter/identifiers")>("@chemdraft/rdkit-adapter/identifiers");
    installRealRdkitModuleLoader();
    vi.mocked(computeStructureIdentifiers).mockImplementation(real.computeStructureIdentifiers);
    try {
      const molecule = moleculeAt("literal", 0, 0);
      molecule.atoms[1] = { ...molecule.atoms[1], element: "N", labelLiteral: true };
      const result = await exportStructureListSmi(documentWith([molecule]));
      expect(result.warnings).toEqual([expect.objectContaining({
        code: "export.smiles_radical_loss",
        message: "Atom a2 (N) is drawn with 0 radical electrons; SMILES reparses with 2 radical electrons."
      })]);
      const rdkit = await ensureRdkit();
      const parsed = rdkit.get_mol(result.contents.split("\t")[0])!;
      try {
        expect(parsed.get_smiles?.()).toBe("C[N]");
      } finally {
        parsed.delete();
      }
    } finally {
      resetRdkitForTesting();
    }
  });
});


it("normalizes differently sized SDF records independently without mutating the document", async () => {
  const document = documentWith([moleculeAt("small", 0, 0, 22, 0), moleculeAt("large", 200, 0, 56, 0)]);
  const before = structuredClone(document);
  const records = (await exportStructureListSdf(document)).contents.split("$$$$").filter(record => record.trim());
  expect(records).toHaveLength(2);
  for (const record of records) {
    const graph = parseMolfileGraph(record.trimStart());
    expect(molfileCoordinateScale(graph.atoms, graph.bonds, 1.5, 22).medianBondLength).toBeCloseTo(1.5, 4);
  }
  expect(document).toEqual(before);
});

describe("atom maps in a stored source structure", () => {
  const fixture = (name: string) => readFileSync(new URL(`../../../packages/fixtures/open-double-bonds/${name}`, import.meta.url), "utf8");
  const opened = (name: string) => {
    const result = openNativeDocument(fixture(name));
    if (!result.document) throw new Error(`Expected ${name} to open`);
    return result;
  };
  const mapCode = "export.atom_maps_dropped";

  beforeEach(async () => {
    const { installNodeRdkitModuleLoader } = await import("@chemdraft/rdkit-adapter/node");
    installNodeRdkitModuleLoader();
    const real = await vi.importActual<typeof import("@chemdraft/rdkit-adapter/identifiers")>("@chemdraft/rdkit-adapter/identifiers");
    vi.mocked(computeStructureIdentifiers).mockImplementation(real.computeStructureIdentifiers);
  });

  it("warns on Copy As SMILES, Copy As MOL, .smi and SDF instead of dropping the maps silently", async () => {
    const { document } = opened("atom-mapped.chemdraft");
    const molecule = document!.pages[0]!.objects[0] as MoleculeObject;
    const smilesWarnings: string[] = [];
    expect(await copyAsSmiles(document!, smilesWarnings)).toBe("CC=CC");
    expect(smilesWarnings.filter(message => message.includes("Atom-map numbers"))).toEqual([
      "Atom-map numbers stored with this structure were dropped from the SMILES export; ChemDraft does not keep them yet."
    ]);
    const molWarnings: string[] = [];
    const molfile = await copyAsMolfileForExport(document!, "v2000", molWarnings);
    expect(molfile).toBeDefined();
    expect(parseMolfileGraph(molfile!).atoms).toHaveLength(4);
    // The CTAB itself: every atom's map column (61-63) is written as 0.
    expect(ctabMapColumns(molfile!)).toEqual(["  0", "  0", "  0", "  0"]);
    expect(molWarnings.filter(message => message.includes("Atom-map numbers"))).toEqual([
      "Atom-map numbers stored with this structure were dropped from the MOL export; ChemDraft does not keep them yet."
    ]);
    const smi = await exportStructureListSmi(document!);
    expect(smi.contents).toBe("CC=CC\t1\n");
    expect(smi.warnings.filter(warning => warning.code === mapCode)).toEqual([
      expect.objectContaining({ objectId: molecule.id, severity: "warning", message: expect.stringContaining("SMILES export") })
    ]);
    const sdf = await exportStructureListSdf(document!);
    expect(sdf.contents).toContain("> <SMILES>\nCC=CC\n");
    expect(ctabMapColumns(sdf.contents)).toEqual(["  0", "  0", "  0", "  0"]);
    // One warning covers the record: its connection table and its SMILES field.
    expect(sdf.warnings.filter(warning => warning.code === mapCode)).toEqual([
      expect.objectContaining({ objectId: molecule.id, severity: "warning", message: expect.stringContaining("SDF export") })
    ]);
  });

  /** The map columns (61-63) of the first CTAB's atom lines, read by the counts line. */
  function ctabMapColumns(text: string): string[] {
    const lines = text.split("\n");
    const counts = lines.findIndex(line => /V2000\s*$/.test(line));
    return lines.slice(counts + 1, counts + 1 + Number(lines[counts]!.slice(0, 3))).map(line => line.slice(60, 63));
  }

  it("pins the full bytes of every export of an unmapped structure", async () => {
    const { document } = opened("open.json");
    const smilesWarnings: string[] = [];
    const molWarnings: string[] = [];
    const exports = {
      smiles: await copyAsSmiles(document!, smilesWarnings),
      mol: await copyAsMolfileForExport(document!, "v2000", molWarnings),
      smi: (await exportStructureListSmi(document!)).contents,
      sdf: (await exportStructureListSdf(document!)).contents
    };
    expect(exports).toMatchInlineSnapshot(`
      {
        "mol": "
        ChemDraft

        4  3  0  0  0  0  0  0  0  0999 V2000
          6.0873   -8.4109    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
          7.3863   -7.6609    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
          8.6854   -8.4109    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
          9.9845   -7.6609    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
        1  2  1  0  0  0  0
        2  3  2  3  0  0  0
        3  4  1  0  0  0  0
      M  END
      ",
        "sdf": "ChemDraft molecule 1
        ChemDraft

        4  3  0  0  0  0  0  0  0  0999 V2000
          6.0873   -8.4109    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
          7.3863   -7.6609    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
          8.6854   -8.4109    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
          9.9845   -7.6609    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
        1  2  1  0  0  0  0
        2  3  2  3  0  0  0
        3  4  1  0  0  0  0
      M  END
      > <SMILES>
      CC=CC

      > <Index>
      1

      $$$$
      ",
        "smi": "CC=CC	1
      ",
        "smiles": "CC=CC",
      }
    `);
    expect(ctabMapColumns(exports.mol!).every(column => column === "  0")).toBe(true);
  });

  it("adds nothing for an unmapped structure", async () => {
    const { document, warnings } = opened("open.json");
    expect(warnings.map(warning => warning.code)).not.toContain("document.atom_maps_not_kept");
    const smilesWarnings: string[] = [];
    await copyAsSmiles(document!, smilesWarnings);
    const molWarnings: string[] = [];
    await copyAsMolfileForExport(document!, "v2000", molWarnings);
    expect([...smilesWarnings, ...molWarnings].some(message => message.includes("Atom-map"))).toBe(false);
    for (const exportList of [exportStructureListSmi, exportStructureListSdf]) {
      expect((await exportList(document!)).warnings.map(warning => warning.code)).not.toContain(mapCode);
    }
  });

  it("names a mapped MOL paste in its status and leaves an unmapped one unchanged", () => {
    const molecule = opened("atom-mapped.chemdraft").document!.pages[0]!.objects[0] as MoleculeObject;
    const paste = (text: string) => applyClipboardPastePayload(createPhase4Document(), {
      kind: "molfile", format: "molfile-v2000", text, sourceType: "text/plain", warnings: []
    } as Parameters<typeof applyClipboardPastePayload>[1], { x: 200, y: 200 });
    expect(paste(molecule.structure).status).toBe("Pasted editable MOL V2000 structure; atom-map numbers are not kept yet; " +
      "they will be dropped on export or when the structure is edited");
    const unmapped = molecule.structure.split("\n").map(line =>
      /^\s+-?\d+\.\d{4}\s/.test(line) ? `${line.slice(0, 60)}  0${line.slice(63)}` : line).join("\n");
    expect(paste(unmapped).status).toBe("Pasted editable MOL V2000 structure");
  });
});
