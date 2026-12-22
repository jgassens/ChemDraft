// The CLI and the three bonds: a SMILES "->" bond builds as a dative arrow from donor to acceptor, and
// the identity molfile every CLI check reads leaves hydrogen bonds out (RULE H) and writes a dashed
// single bond as the single bond it is (RULE D), read with the real engine over the shared table.
import { describe, expect, it, vi } from "vitest";
import { createEmptyDocument, isDativeBond, type ChemDraftDocument, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import { hydrogenBondCases, withDashedSingleBonds, withHydrogenBonds } from "@chemdraft/layout-engine/testing";
import { buildSmilesDocument, canonicalSmiles, currentMoleculeIdentityMolfile, documentWithPhysicalStyle, externalIdentityMolfile,
  type BuiltSmilesDocument } from "./document";

vi.setConfig({ testTimeout: 60_000 });

describe("a SMILES dative bond", () => {
  it.each(["N->[Pt+2](<-N)(Cl)Cl", "[Zn+2]<-N"])("builds %s as arrows from the donor N to the metal", async smiles => {
    const built = await buildSmilesDocument(smiles);
    const datives = built.molecule.bonds.filter(isDativeBond);
    expect(datives.length).toBeGreaterThan(0);
    for (const bond of datives) {
      expect(bond.display).toEqual({ bondStyle: "dashed", dativeArrow: true });
      expect(built.molecule.atoms.find(atom => atom.id === bond.fromAtomId)?.element).toBe("N");
    }
    expect(await canonicalSmiles(built.identityMolfile, "identity")).toBe(await canonicalSmiles(smiles, "input"));
  });
});

/** The molecule as the CLI's identity checks read it, with its hydrogen bonds listed first so a
 * position counted over every drawn bond would be wrong. */
function hydrogenBondsFirst(molecule: MoleculeObject): MoleculeObject {
  const hydrogen = molecule.bonds.filter(bond => bond.order === "hydrogen");
  return { ...molecule, bonds: [...hydrogen, ...molecule.bonds.filter(bond => bond.order !== "hydrogen")] };
}

// Not the zinc case: its arrow points from Zn to N, which RDKit counts on the N (the acceptor), so the
// CLI refuses that drawing with or without hydrogen bonds.
const readable = hydrogenBondCases.filter(testCase =>
  ["ethanol chain", "toluene Kekule", "acetic acid dimer", "base pair (uracil and 2-aminopyridine)",
    "pyridine on zinc", "charged ammonium acetate", "13C methanol", "(R)-butan-2-ol with a wedge", "naphthalene drawn aromatic"]
    .includes(testCase.name));

describe.each(readable.map(testCase => [testCase.name, testCase] as const))("RULE H and RULE D in the CLI: %s", (_name, testCase) => {
  it("writes the same identity molfile and canonical SMILES", async () => {
    const plain = await currentMoleculeIdentityMolfile(testCase.molecule);
    const hydrogen = await currentMoleculeIdentityMolfile(hydrogenBondsFirst(withHydrogenBonds(testCase)));
    expect(hydrogen).toEqual(plain);
    expect(hydrogen.contents).not.toMatch(/^M {2}V30 \d+ 10 /m);
    // The external molfile (MOL and SDF export) is written by the user-facing writer; it still leaves them out.
    const external = (molecule: MoleculeObject) => externalIdentityMolfile({ molecule, identityMolfile: plain.contents } as BuiltSmilesDocument);
    expect(external(hydrogenBondsFirst(withHydrogenBonds(testCase)))).toBe(external(testCase.molecule));
    const dashed = await currentMoleculeIdentityMolfile(withDashedSingleBonds(testCase));
    expect(dashed.format).toBe(plain.format);
    expect(await canonicalSmiles(dashed.contents, "dashed")).toBe(await canonicalSmiles(plain.contents, "plain"));
  });

  it("restyles a document and keeps its hydrogen bonds", async () => {
    const molecule = hydrogenBondsFirst(withHydrogenBonds(testCase));
    const empty = createEmptyDocument();
    const document: ChemDraftDocument = { ...empty, pages: [{ ...empty.pages[0]!, objects: [molecule] }] };
    const styled = (await documentWithPhysicalStyle(document)).pages[0]!.objects[0] as MoleculeObject;
    const pairs = (bonds: readonly MoleculeBond[]) => bonds.filter(bond => bond.order === "hydrogen").map(bond => bond.id);
    expect(pairs(styled.bonds)).toEqual(pairs(molecule.bonds));
    expect(await canonicalSmiles(styled.structure, "styled")).toBe(await canonicalSmiles((await currentMoleculeIdentityMolfile(testCase.molecule)).contents, "plain"));
  });
});
