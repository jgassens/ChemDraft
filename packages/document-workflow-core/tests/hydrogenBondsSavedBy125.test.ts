// What release 1.2.5 really leaves in a file holding a hydrogen bond, which it reads as a dative bond.
// The fixture was made on 2026-12-22 by the code of 6304ec56: this version saved each molecule with and
// without its hydrogen bond, and 6304ec56 opened that file (openNativeDocument), then retyped an atom
// (applyNativeAtomElementTarget; "edit"), validated with RDKit (applyAnalysisToSelectedMolecule; "validate"),
// did both, or committed a 20 degree turn (flattenSpunMolecule; "spin"), and saved it (serializeDocument).
// Only line breaks were added.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { chemicalMolecule, deserializeDocument, isHydrogenBond, type MoleculeObject } from "@chemdraft/chem-core";
import { ensureRdkit } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import {
  chemicalIdentityMolfile, moleculeSmiles, refreshNativeSingleBondGraph, withImpliedRadicalChemistryRederived, withImpliedRadicalChemistryRederivedOnOpen,
  withSoundStoredChemistry
} from "../src/index";

beforeAll(async () => { installNodeRdkitModuleLoader(); await ensureRdkit(); }, 60_000);

const read = deserializeDocument(readFileSync(new URL("./fixtures/hydrogenBonds-saved-by-1.2.5.json", import.meta.url), "utf8"));
const opened = withImpliedRadicalChemistryRederivedOnOpen(read);
const moleculeIn = (document: typeof read, id: string) => document.pages[0]!.objects.find((object): object is MoleculeObject => object.id === id)!;

const canonical = async (text: string) => (await computeStructureIdentifiers(text))!.smiles!;
const flat = (smiles: string) => canonical(smiles.replace(/@+|[\\/]/g, ""));

const names = ["water-methanol", "aminoethenol", "butanol-wedge", "methoxyethane", "methoxyethanol"];
describe.each(names)("%s, its hydrogen bond read as a real bond by 1.2.5", name => {
  it.each(["edit", "validate", "both", "spin"])("after %s opens with a text and a record that are the drawing's", async state => {
    const saved = moleculeIn(read, `${name}.${state}.hb`), repaired = moleculeIn(opened.document, `${name}.${state}.hb`);
    const control = moleculeIn(opened.document, `${name}.${state}.plain`);
    expect(saved.bonds.some(isHydrogenBond)).toBe(true);
    expect([repaired.atoms, repaired.bonds]).toEqual([saved.atoms, saved.bonds]);

    const drawing = await canonical(chemicalIdentityMolfile(repaired)), text = await canonical(repaired.structure);
    // A SMILES of the native writer states no stereo; a table keeps the wedge.
    expect(text).toBe(repaired.structureFormat === "smiles" ? await flat(drawing) : drawing);
    expect(drawing).toBe(await canonical(chemicalIdentityMolfile(control)));

    const { stereochemistry: _labels, ...record } = repaired.chemistry!;
    const { stereochemistry: _none, ...expected } = refreshNativeSingleBondGraph(control, control.atoms, control.bonds).chemistry!;
    expect(record).toEqual(expected);
    expect([record.formula, record.exactMass, record.totalCharge]).toEqual([control.chemistry!.formula, control.chemistry!.exactMass, control.chemistry!.totalCharge]);

    const offline = await moleculeSmiles(repaired, 0, [], undefined);
    expect(offline).toBe(await moleculeSmiles({ ...chemicalMolecule(repaired), structure: "" } as MoleculeObject, 0, [], undefined));
    expect(await canonical(offline)).toBe(await canonical(await moleculeSmiles(control, 0, [], undefined)));
  });
});

describe("the whole file", () => {
  it("opens without a warning, keeps every molecule that holds no hydrogen bond, and settles in one pass", () => {
    expect(opened.warnings).toEqual([]);
    for (const object of read.pages[0]!.objects) if (object.id.endsWith(".plain")) expect(moleculeIn(opened.document, object.id)).toBe(object);
    expect(withImpliedRadicalChemistryRederived(opened.document)).toBe(opened.document);
  });

  it("keeps what 1.2.5 left right: the text beside a Validate record, and the record beside a spun text", () => {
    for (const name of names) {
      expect(moleculeIn(opened.document, `${name}.validate.hb`).structure).toBe(moleculeIn(read, `${name}.validate.hb`).structure);
      expect(moleculeIn(opened.document, `${name}.spin.hb`).chemistry).toBe(moleculeIn(read, `${name}.spin.hb`).chemistry);
    }
  });

  it("keeps a right Validate record, which counts the atoms of a group label written out", () => {
    for (const name of ["methoxyethane", "methoxyethanol"]) {
      const { atoms, chemistry } = moleculeIn(read, `${name}.validate.plain`);
      expect(chemistry!.atomCount).toBeGreaterThan(atoms.length);
      expect(withSoundStoredChemistry({ ...moleculeIn(opened.document, `${name}.validate.hb`), chemistry }).chemistry).toBe(chemistry);
    }
  });

  it("writes a table for a wedge, and for the E/Z of a table, which the native SMILES cannot state", () => {
    const tables = names.flatMap(name => ["edit", "both", "spin"].map(state => `${name}.${state}`))
      .filter(id => moleculeIn(opened.document, `${id}.hb`).structureFormat === "molfile-v3000");
    expect(tables).toEqual(["aminoethenol.spin", "butanol-wedge.edit", "butanol-wedge.both", "butanol-wedge.spin"]);
  });
});
