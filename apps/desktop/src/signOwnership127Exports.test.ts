// F9 of the review of the 1.2.7 sign rule: File Export for SMILES and SDF says when the drawing's signs do not match a saved
// charge, as every other export route does (the exported chemistry is always the saved charges), and the shared warning
// also covers explicit signs that show more than an atom saves, with no unresolved sign and no uncovered flag to point at.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  admitParsedDocument, createEmptyDocument, serializeDocument,
  type ChemDraftDocument, type DocumentObject, type ElectronMarkObject, type MoleculeAtom, type MoleculeObject
} from "@chemdraft/chem-core";
import {
  nativeDocumentSignExportWarnings, nativeSingleBondGraphMetadata, nativeSingleBondGraphSmiles, SIGN_OPENING_REPORT_CODE,
  UNRESOLVED_ELECTRON_MARK_EXPORT_CODE
} from "@chemdraft/document-workflow-core";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { registerRdkitWasmLoader } from "./rdkitWasmLoader";
import * as workflow from "./documentWorkflow";
import { exportStructureListSdf, exportStructureListSmi } from "./structureListExport";

vi.mock("@chemdraft/rdkit-adapter/identifiers", () => ({ computeStructureIdentifiers: vi.fn() }));
vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));

beforeEach(() => {
  vi.mocked(computeStructureIdentifiers).mockReset().mockResolvedValue(undefined);
  vi.mocked(registerRdkitWasmLoader).mockReset();
});

const NOW = "2026-12-31T00:00:00.000Z";

function ethane(atoms: MoleculeAtom[] = [
  { id: "a", element: "C", x: 200, y: 200, formalCharge: 0 }, { id: "b", element: "C", x: 222, y: 200, formalCharge: 0 }
]): MoleculeObject {
  const bonds = [{ id: "ab", fromAtomId: "a", toAtomId: "b", order: "single" as const }];
  return { id: "m", type: "molecule", x: 200, y: 200, width: 22, height: 0, rotation: 0, style: {}, atoms, bonds,
    structureFormat: "smiles", structure: nativeSingleBondGraphSmiles(atoms, bonds),
    chemistry: nativeSingleBondGraphMetadata(atoms, bonds), superatoms: [], rGroups: [] };
}

function sign(id: string, cx: number, cy: number, extra: Partial<ElectronMarkObject> = {}): ElectronMarkObject {
  return { id, type: "electron-mark", markKind: "charge", charge: 1, x: cx - 4, y: cy - 4, width: 8, height: 8, rotation: 0,
    style: {}, anchor: { kind: "point", point: { x: cx, y: cy } }, ...extra };
}

const documentOf = (objects: DocumentObject[]): ChemDraftDocument => {
  const document = createEmptyDocument({ pageId: "p", now: NOW });
  document.pages[0]!.objects = objects;
  return document;
};

/** The drawing as opening leaves it: a + with no atom to take it is recorded unresolved. */
function opened(objects: DocumentObject[]): ChemDraftDocument {
  const read = workflow.openNativeDocument(serializeDocument(documentOf(objects)));
  if (!read.document) throw new Error("did not open");
  expect(read.warnings.some(warning => warning.code === SIGN_OPENING_REPORT_CODE)).toBe(true);
  return workflow.normalizeCommittedDocument(admitParsedDocument(read.document), { preserveElectronMarks: true });
}

describe("File Export for SMILES and SDF carries the sign warning", () => {
  it.each([["SMILES", exportStructureListSmi], ["SDF", exportStructureListSdf]] as const)(
    "%s: a drawing with an unresolved sign exports its saved charges and says so; the copy scope said so too", async (_name, exportList) => {
      const document = opened([ethane(), sign("s", 400, 400)]);
      expect(document.pages[0]!.objects.find(object => object.id === "s")).toMatchObject({ atomAssociation: "unresolved" });
      expect(workflow.copyScopeSignExportWarnings(document)).toHaveLength(1);
      const result = await exportList(document);
      expect(result.contents).not.toBe("");
      expect(result.warnings.filter(warning => warning.code === UNRESOLVED_ELECTRON_MARK_EXPORT_CODE)).toEqual([expect.objectContaining({
        severity: "warning",
        message: "Some charge or radical signs do not match an atom's saved charge; the exported chemistry uses the saved charges."
      })]);
    });

  it.each([["SMILES", exportStructureListSmi], ["SDF", exportStructureListSdf]] as const)(
    "%s: a clean drawing carries no sign warning", async (_name, exportList) => {
      const result = await exportList(documentOf([ethane()]));
      expect(result.warnings.map(warning => warning.code)).not.toContain(UNRESOLVED_ELECTRON_MARK_EXPORT_CODE);
    });
});

describe("the shared sign warning covers explicit signs beyond the saved share", () => {
  const onAtom = { kind: "atom" as const, objectId: "m", atomId: "b" };
  const explicit = (id: string, y: number, extra: Partial<ElectronMarkObject> = {}) =>
    sign(id, 222, y, { anchor: onAtom, atomAssociation: "explicit", ...extra });
  const withB = (fields: Partial<MoleculeAtom>) => ethane([
    { id: "a", element: "C", x: 200, y: 200, formalCharge: 0 }, { id: "b", element: "C", x: 222, y: 200, formalCharge: 0, ...fields }
  ]);

  it.each([
    ["two + on an atom that saves +1", [withB({ formalCharge: 1, markCharge: 1 }), explicit("o1", 185), explicit("o2", 215)]],
    ["a + on an atom that saves none", [withB({}), explicit("o1", 185)]],
    ["a − on an atom that saves +1", [withB({ formalCharge: 1, markCharge: 1 }), explicit("o1", 185), explicit("o2", 215, { charge: -1 })]],
    ["two dots on an atom that saves one electron", [withB({ markRadicals: 1 }),
      explicit("o1", 185, { markKind: "radical-dot", charge: undefined }), explicit("o2", 215, { markKind: "radical-dot", charge: undefined })]]
  ])("%s: warned, with no unresolved sign and no uncovered flag in the drawing", (_name, objects) => {
    const document = documentOf(objects);
    expect(document.pages[0]!.objects.some(object => object.type === "electron-mark" && object.atomAssociation === "unresolved")).toBe(false);
    expect(nativeDocumentSignExportWarnings(document).map(warning => warning.code)).toEqual([UNRESOLVED_ELECTRON_MARK_EXPORT_CODE]);
  });

  it.each([
    ["a + on an atom that saves +1", [withB({ formalCharge: 1, markCharge: 1 }), explicit("o1", 185)]],
    ["a saved +1 shown by the label's letters", [withB({ element: "NH3+", formalCharge: 1, markCharge: 1 })]],
    ["a free explicit sign", [withB({}), sign("free", 400, 400, { atomAssociation: "explicit" })]]
  ])("%s: no warning", (_name, objects) => {
    expect(nativeDocumentSignExportWarnings(documentOf(objects))).toEqual([]);
  });
});
