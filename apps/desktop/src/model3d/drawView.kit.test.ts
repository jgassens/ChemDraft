// The test kit's own checks (drawViewTestKit.ts): its readers tell a compound from its mirror image, and each corpus
// structure is what its name says, so a structure that quietly lost its feature can't pass the corpus for it.
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import { describe, expect, it } from "vitest";
import { drawSmiles } from "../atomPull/atomPullTestKit";
import { prepareSpin3dFlatten } from "./drawView";
import { OCL, STRUCTURES, placeStructure, readCompound } from "./drawViewTestKit";

describe("the test readers", () => {
  it("tell (R)- from (S)-2-butanol by SMILES and CIP in both readers", async () => {
    const rdkit = await ensureRdkit();
    const [r, s] = ["C[C@@H](O)CC", "C[C@H](O)CC"].map(smiles => readCompound(rdkit, drawSmiles(rdkit, smiles)));
    expect(r!.rdkitSmiles).not.toBe(s!.rdkitSmiles);
    expect(r!.oclSmiles).toBe(r!.rdkitSmiles);
    expect(r!.rdkitCip).toMatch(/R/);
    expect(s!.oclCip).toMatch(/S/);
  });
});

const structure = (name: string) => {
  const found = STRUCTURES.find(candidate => candidate.name === name);
  if (!found) throw new Error(`no structure ${name}`);
  return found;
};

describe("each corpus structure is what its name says", () => {
  it("a radical stored as ChemDraft stores one: a radical dot on the page and the atom's count", async () => {
    const rdkit = await ensureRdkit();
    const { molecule, others } = placeStructure(structure("propyl radical (a radical dot)"), rdkit);
    expect(others.filter(object => object.type === "electron-mark" && object.markKind === "radical-dot")).toHaveLength(1);
    expect(molecule.atoms[2]!.markRadicals).toBe(1);
    const reading = readCompound(rdkit, molecule);
    expect(reading.rdkitSmiles).toBe("[CH2]CC");
    expect(reading.radicals).toBe(JSON.stringify([[molecule.atoms[2]!.id, 1]]));
  });

  it("one center with one wedge and one hashed hydrogen, read alike by both readers", async () => {
    const rdkit = await ensureRdkit();
    const { molecule } = placeStructure(structure("one center with a wedge and a hashed hydrogen"), rdkit);
    const marked = molecule.bonds.filter(bond => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed");
    expect(marked.map(bond => bond.display!.bondStyle).sort()).toEqual(["hashed", "wedge"]);
    const center = molecule.atoms[1]!.id;
    expect(marked.every(bond => bond.fromAtomId === center)).toBe(true);
    const hashed = marked.find(bond => bond.display!.bondStyle === "hashed")!;
    expect(molecule.atoms.find(atom => atom.id === hashed.toAtomId)!.element).toBe("H");
    const reading = readCompound(rdkit, molecule);
    expect(reading.rdkitCip).toBe(JSON.stringify([[[1, "(R)"]], []]));
    expect(reading.oclCip).toBe(JSON.stringify([[1, "R"]]));
  });

  it("a specified center beside a typed Ph", async () => {
    const rdkit = await ensureRdkit();
    const { molecule } = placeStructure(structure("a specified center beside a typed Ph"), rdkit);
    expect(molecule.atoms[2]).toMatchObject({ element: "Ph", labelLiteral: true });
    const center = molecule.atoms[1]!.id;
    expect(molecule.bonds.some(bond => bond.fromAtomId === center &&
      (bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed"))).toBe(true);
    const reading = readCompound(rdkit, molecule);
    expect(reading.rdkitSmiles).toMatch(/@/);
    const [[[index, label]]] = JSON.parse(reading.rdkitCip) as [[number, string][]];
    expect(index).toBe(1);
    expect(reading.oclCip).toBe(JSON.stringify([[1, label!.replace(/[()]/g, "")]]));
  });

  it("a true meso compound: R and S", async () => {
    const rdkit = await ensureRdkit();
    const { molecule } = placeStructure(structure("meso-tartaric acid (R,S)"), rdkit);
    const reading = readCompound(rdkit, molecule);
    const labels = (JSON.parse(reading.rdkitCip) as [[number, string][]])[0].map(([, label]) => label).sort();
    expect(labels).toEqual(["(R)", "(S)"]);
    expect(reading.oclSmiles).toBe(reading.rdkitSmiles);
  });

  it("an allene and a biaryl, each with an axis OpenChemLib finds, specified by a wedge on no stereocenter or not specified", async () => {
    const rdkit = await ensureRdkit();
    for (const [name, kind, specified] of [
      ["2,3-pentadiene with a specified axis", "allene", true],
      ["2,3-pentadiene (allene, axis not specified)", "allene", false],
      ["dimethyl dinitro biphenyl with a specified axis", "atropisomer", true],
      ["dimethyl dinitro biphenyl (biaryl, axis not specified)", "atropisomer", false]
    ] as const) {
      const { molecule } = placeStructure(structure(name), rdkit);
      const prepared = prepareSpin3dFlatten(molecule, OCL);
      expect(prepared.unrepresentableStereoKinds, name).toEqual([kind]);
      const wedges = molecule.bonds.filter(bond => bond.display?.bondStyle === "wedge");
      expect(wedges.length, name).toBe(specified ? 1 : 0);
      for (const wedge of wedges) expect(prepared.stereoCenterAtomIds?.has(wedge.fromAtomId), name).toBe(false);
    }
    // RDKit reads the drawn biaryl axis.
    const { molecule } = placeStructure(structure("dimethyl dinitro biphenyl with a specified axis"), rdkit);
    expect(readCompound(rdkit, molecule).rdkitCip).toMatch(/\(P\)|\(M\)/);
  });

  it("a hydrogen bond and a dative bond, which the corpus compares apart from SMILES", async () => {
    const rdkit = await ensureRdkit();
    const hydrogen = readCompound(rdkit, placeStructure(structure("salicylaldehyde with its hydrogen bond"), rdkit).molecule);
    expect(hydrogen.contacts).toMatch(/"hydrogen"/);
    const dative = readCompound(rdkit, placeStructure(structure("typed NH3 on a dative bond"), rdkit).molecule);
    expect(dative.contacts).toMatch(/"dashed"/);
  });

  it("every structure has a name of its own, and every allowance for refusals says why", () => {
    expect(new Set(STRUCTURES.map(candidate => candidate.name)).size).toBe(STRUCTURES.length);
    for (const candidate of STRUCTURES) if (candidate.refusals) expect(candidate.refusals.why.length, candidate.name).toBeGreaterThan(10);
  });
});
