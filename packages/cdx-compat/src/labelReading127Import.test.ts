// A file written by an earlier release opens as it did: a spelled hydride with a zero-padded count and a charge
// ("H3N01+") is that hydride with its charge, never literal text with a different formula.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { MoleculeObject } from "@chemdraft/chem-core";
import { chemicalIdentitySource, nativeSingleBondGraphMetadata } from "../../document-workflow-core/src/index";
import { openChemDraftPayload } from "./index";

const open = () => {
  const result = openChemDraftPayload(readFileSync(new URL("./fixtures/labels127/legacyZeroPaddedHydride.cdxml", import.meta.url), "utf8"));
  const molecule = result.document?.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule");
  if (!molecule) throw new Error("no molecule imported");
  return { result, molecule };
};

describe("a legacy CDXML node for a charged hydride with a zero-padded count", () => {
  it("opens as the hydride with its own charge, counted as methylammonium", () => {
    const { molecule } = open();
    expect(molecule.atoms[1]).toMatchObject({ element: "H3N01", formalCharge: 1 });
    expect(nativeSingleBondGraphMetadata(molecule.atoms, molecule.bonds)).toMatchObject({ formula: "CH6N", totalCharge: 1 });
  });

  it("is written to the identity molfile as nitrogen, never an R-group placeholder", () => {
    const { molfile } = chemicalIdentitySource(open().molecule, [], "v2000");
    const symbols = molfile.split("\n").slice(4, 6).map((line) => line.slice(31, 34).trim());
    expect(symbols).toEqual(["C", "N"]);
    expect(molfile).not.toContain("R#");
  });
});
