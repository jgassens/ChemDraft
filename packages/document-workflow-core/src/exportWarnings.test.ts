import { describe, expect, it } from "vitest";
import { nativeAtomValidationState, nativeSingleBondGraphMetadata } from "./atoms";
import { nativeDocumentExportWarnings, nativeMoleculeExportWarnings } from "./exportWarnings";
import { moleculeSmiles, nativeSmilesRadicalWarnings } from "./moleculeSmiles";
import type { ExportWarning } from "@chemdraft/export-engine";
import { invalidCarbonDocument, invalidCarbonMolecule, invalidCarbonWarning } from "../test/invalidStructureFixtures";
import { chargeSeparationCases } from "../test/chargeSeparationFixtures";
import { createEmptyDocument, type ChemDraftDocument, type DocumentObject } from "@chemdraft/chem-core";

describe("unassigned opening signs in export warnings", () => {
  const warning = {
    code: "export.unresolved_electron_mark",
    message: "Some charge or radical signs do not match an atom's saved charge; the exported chemistry uses the saved charges.",
    severity: "warning"
  };
  const documentWith = (objects: DocumentObject[]): ChemDraftDocument => {
    const document = createEmptyDocument({ pageId: "p", now: "2026-12-30T00:00:00.000Z" });
    document.pages[0]!.objects = objects;
    return document;
  };
  const molecule = (markShareUncovered?: { charge?: number; radicals?: number }): DocumentObject => ({
    id: "m", type: "molecule", x: 100, y: 100, width: 0, height: 0, rotation: 0, style: {},
    structureFormat: "unknown", structure: "", atoms: [{
      id: "c", element: "C", x: 100, y: 100, formalCharge: 0,
      ...(markShareUncovered !== undefined ? { markShareUncovered } : {})
    }], bonds: [], superatoms: [], rGroups: []
  });
  const sign = (atomAssociation?: "explicit" | "unresolved"): DocumentObject => ({
    id: "s", type: "electron-mark", markKind: "charge", charge: 1,
    x: 106, y: 96, width: 8, height: 8, rotation: 0, style: {},
    anchor: { kind: "point", point: { x: 110, y: 100 } },
    ...(atomAssociation ? { atomAssociation } : {})
  });

  it("is absent without an unresolved mark or uncovered-share record, including with ordinary signs", () => {
    expect(nativeDocumentExportWarnings(documentWith([molecule(), sign()]))).toEqual([]);
    expect(nativeDocumentExportWarnings(documentWith([molecule(), sign("explicit")]))).toEqual([]);
  });

  it.each([
    ["an unresolved mark", [molecule(), sign("unresolved")]],
    ["an uncovered charge", [molecule({ charge: 1 })]],
    ["an uncovered radical share", [molecule({ radicals: 1 })]]
  ])("appears for %s", (_name, objects) => {
    expect(nativeDocumentExportWarnings(documentWith(objects))).toEqual([warning]);
  });

  it("appears for a nonzero uncovered share even when every sign is owned", () => {
    const owned = {
      ...sign("explicit"), anchor: { kind: "atom", objectId: "m", atomId: "c" }
    } as DocumentObject;
    expect(nativeDocumentExportWarnings(documentWith([molecule({ charge: 1 }), owned]))).toEqual([warning]);
  });

  it.each([{}, { charge: 0 }, { radicals: 0 }, { charge: 0, radicals: 0 }])(
    "is absent for an empty or zero-valued uncovered-share record %j", markShareUncovered => {
      expect(nativeDocumentExportWarnings(documentWith([molecule(markShareUncovered), sign("explicit")]))).toEqual([]);
    });

  it("appears once per document when several pages and records need it", () => {
    const document = documentWith([molecule({ charge: 1 }), sign("unresolved")]);
    document.pages.push({ ...document.pages[0]!, id: "p2", objects: [molecule({ radicals: 2 }), sign("unresolved")] });
    expect(nativeDocumentExportWarnings(document)).toEqual([warning]);
  });
});

describe.each([false, true])("invalid structure diagnostics (suppressed=%s)", suppressed => {
  it("retains validation and metadata independently of badge suppression", () => {
    const molecule = invalidCarbonMolecule(suppressed);
    const state = nativeAtomValidationState(molecule.atoms[0]!, molecule.bonds, 0, molecule.atoms);
    expect(state).toMatchObject({ valid: false, invalidReason: "C has unsupported valence 5." });
    expect(state.warningSuppressed).toBe(suppressed ? true : undefined);
    const metadata = nativeSingleBondGraphMetadata(molecule.atoms, molecule.bonds);
    expect(metadata.warnings).toContainEqual(expect.objectContaining({
      message: "C atom a1 has unsupported valence 5.", objectId: "a1"
    }));
  });
  it("uses drawn atom indices and one warning per problem even with stale metadata", () => {
    const molecule = invalidCarbonMolecule(suppressed);
    const expected = [{ code: "export.invalid_structure", message: invalidCarbonWarning,
      severity: "warning", objectId: molecule.id }];
    expect(nativeMoleculeExportWarnings(molecule)).toEqual(expected);
    expect(nativeDocumentExportWarnings(invalidCarbonDocument(suppressed))).toEqual(expected);
    molecule.atoms[2]!.element = "Qq";
    expect(nativeMoleculeExportWarnings(molecule)).toHaveLength(2);
    expect(nativeMoleculeExportWarnings(molecule)[1]!.message).toContain("Qq3");
  });
  it.each([undefined, async () => undefined])("warns on native SMILES with absent/rejecting engine", async engine => {
    const warnings: ExportWarning[] = [];
    const contents = await moleculeSmiles(invalidCarbonMolecule(suppressed), 0, warnings, engine);
    expect(contents).not.toBe("");
    expect(warnings).toContainEqual(expect.objectContaining({ message: invalidCarbonWarning }));
  });
  it("writes the current invalid graph instead of a stale stored valid SMILES", async () => {
    const molecule = { ...invalidCarbonMolecule(suppressed), structureFormat: "smiles" as const, structure: "CC" };
    const warnings: ExportWarning[] = [];
    const contents = await moleculeSmiles(molecule, 0, warnings, undefined);
    expect(contents.match(/C/g)).toHaveLength(6);
    expect(warnings).toContainEqual(expect.objectContaining({ message: invalidCarbonWarning }));
  });
});
function incompleteNitrogen() {
  const molecule = invalidCarbonMolecule();
  molecule.atoms = molecule.atoms.slice(0, 2);
  molecule.bonds = molecule.bonds.slice(0, 1);
  Object.assign(molecule.atoms[0]!, { element: "N", labelLiteral: true });
  return molecule;
}

describe.each([
  { route: "native", compute: undefined }
])("specific problem accounting ($route)", ({ compute }) => {
  it("keeps the main incomplete-N output and diagnostic exactly, without mutating the graph", async () => {
    const molecule = incompleteNitrogen();
    const before = structuredClone(molecule);
    const warnings: ExportWarning[] = [];
    expect(await moleculeSmiles(molecule, 0, warnings, compute)).toBe(compute ? "C[N]" : "[N]C");
    expect(warnings).toEqual([{
      code: "export.smiles_radical_loss", severity: "warning", objectId: molecule.id,
      message: compute
        ? "Atom a1 (N) is drawn with 0 radical electrons; SMILES reparses with 2 radical electrons."
        : "Atom a1 (N) is drawn with 0 radical electrons; SMILES would imply 2 radical electrons with its hydrogen count and formal charge."
    }]);
    expect(molecule).toEqual(before);
  });

  it.each([0, 1])("still names a five-bond carbon with %s drawn radicals", async markRadicals => {
    const molecule = invalidCarbonMolecule();
    molecule.atoms[0]!.markRadicals = markRadicals;
    const warnings: ExportWarning[] = [];
    expect(await moleculeSmiles(molecule, 0, warnings, compute)).not.toBe("");
    expect(warnings).toContainEqual({
      code: "export.invalid_structure", severity: "warning", objectId: molecule.id,
      message: `C1 has unsupported valence ${5 + markRadicals}.`
    });
    if (markRadicals) expect(warnings).toContainEqual(expect.objectContaining({
      code: "export.smiles_radical_loss", message: expect.stringContaining("Atom a1 (C)")
    }));
  });
});

it("never trusts stale stored CC for an incomplete N-C graph without RDKit", async () => {
  const molecule = { ...incompleteNitrogen(), structureFormat: "smiles" as const, structure: "CC" };
  const warnings: ExportWarning[] = [];
  expect(await moleculeSmiles(molecule, 0, warnings, undefined)).toBe("[N]C");
  expect(warnings).toEqual([expect.objectContaining({ code: "export.smiles_radical_loss" })]);
  // Filtering the output diagnostic must never filter the raw validity guard.
  expect(nativeMoleculeExportWarnings(molecule)).toEqual([expect.objectContaining({
    code: "export.invalid_structure", message: "N1 has 1 of 3 bonds."
  })]);
});

it("does not suppress nitro validation without evidence that sanitization applied", async () => {
  const molecule = chargeSeparationCases.find(entry => entry.name === "nitro")!.molecule;
  const warnings: ExportWarning[] = [];
  await moleculeSmiles(molecule, 0, warnings, async () => ({ smiles: "C[N+](=O)[O-]" }));
  expect(warnings).toEqual([expect.objectContaining({
    code: "export.invalid_structure", message: "N1 has unsupported valence 5."
  })]);
});

// A P or S with a bond sum between RDKit's allowed valences that draws no H (typed, or stating 0): the radical
// warning explains it, so its valence diagnostic is not repeated.
it.each([
  ["a typed P", { element: "P", labelLiteral: true as const }],
  ["a P stating 0 H", { element: "P", hydrogenCount: 0 }]
])("warns once for %s", (_name, centre) => {
  const base = invalidCarbonMolecule();
  const molecule = {
    ...base,
    atoms: [
      { ...base.atoms[0]!, ...centre },
      { ...base.atoms[1]!, element: "C" }, { ...base.atoms[2]!, element: "C" }, { ...base.atoms[3]!, element: "O" }
    ],
    bonds: base.bonds.slice(0, 3).map((bond, index) => ({ ...bond, order: index === 2 ? "double" as const : "single" as const }))
  };
  expect(nativeMoleculeExportWarnings(molecule)).toHaveLength(1);
  const evidence = { inferredRadicals: new Map<string, number>() };
  expect(nativeSmilesRadicalWarnings(molecule, evidence)).toHaveLength(1);
  expect(nativeMoleculeExportWarnings(molecule, evidence)).toEqual([]);
});
