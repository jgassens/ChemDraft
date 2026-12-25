import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MODEL3D_KEY, readModel3d, readSerializedDocument, type ChemDraftDocument, type MoleculeObject } from "@chemdraft/chem-core";
import { ChemDraftDocumentSchema as Released111DocumentSchema } from "../../chem-core/src/__fixtures__/v1.1.1/schemas";
import { storedModelDocuments } from "../../chem-core/src/__fixtures__/model3d/storedModelDocument";
import { openChemDraftPayload } from "./index";

// Files that released versions wrote after opening a file with a 3D Workshop model (chem-core
// model3d.ts). This branch wrote branch/with.*; each tag's own chem-core and cdx-compat read them
// with no warning and saved them again (resaved.*), and saved them once more after an atom was
// added there (atom-added.*). See docs/architecture/model3d-storage.md for how they were made.
const fixture = (path: string) => readFileSync(new URL(`../../chem-core/src/__fixtures__/model3d/released/${path}`, import.meta.url), "utf8");
const moleculeOf = (document: ChemDraftDocument | undefined) => document!.pages[0]!.objects[0] as MoleculeObject;
const { model, withModel } = storedModelDocuments();

function open(name: string, form: "json" | "chemdraft"): MoleculeObject {
  const contents = fixture(`${name}.${form}`);
  if (form === "json") {
    const read = readSerializedDocument(contents);
    expect(read.warnings).toEqual([]);
    return moleculeOf(read.document);
  }
  const opened = openChemDraftPayload(contents);
  expect(opened.warnings).toEqual([]);
  expect(opened.conflict).toBeUndefined();
  return moleculeOf(opened.document);
}

describe("files with a 3D model in released versions", () => {
  it("this branch's files are what the fixture builds and the frozen 1.1.1 schema accepts them", () => {
    expect(JSON.parse(fixture("branch/with.json"))).toEqual(JSON.parse(JSON.stringify(withModel)));
    expect(Released111DocumentSchema.safeParse(JSON.parse(fixture("branch/with.json"))).success).toBe(true);
    expect(readModel3d(open("branch/with", "chemdraft"))).toEqual({ status: "current", model });
  });

  it.each(["v1.2.5", "v1.2.0", "v1.1.1"])("%s kept the record equal through its own save, and current", tag => {
    for (const form of ["json", "chemdraft"] as const) {
      const molecule = open(`${tag}/resaved`, form);
      expect(molecule.compatibility?.unknown[MODEL3D_KEY]).toEqual(model);
      expect(readModel3d(molecule)).toEqual({ status: "current", model });
      expect(molecule.atoms).toEqual(moleculeOf(withModel).atoms);
    }
  });

  it.each(["v1.2.5", "v1.2.0", "v1.1.1"])("an atom added in %s makes this branch report the model outdated", tag => {
    for (const form of ["json", "chemdraft"] as const) {
      const molecule = open(`${tag}/atom-added`, form);
      expect(molecule.atoms.some(atom => atom.id === "added")).toBe(true);
      expect(molecule.compatibility?.unknown[MODEL3D_KEY]).toEqual(model);
      const read = readModel3d(molecule);
      expect(read.status).toBe("outdated");
      expect(read.status === "outdated" && read.reason).toMatch(/Atoms/);
    }
  });
});
