// One reading of a label: a typed "Ac", "Pr" or "Ts" bonded to a carbon is acetyl, propyl or tosyl in every reader
// that tells the user a chemical answer, exactly as Copy As SMILES writes it; an atom whose element IS actinium or
// praseodymium (not a typed label) stays that element in all of them.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatch, createEmptyDocument, type ChemDraftDocument, type MoleculeAtom, type MoleculeBond, type MoleculeObject } from "@chemdraft/chem-core";
import {
  liveStereoPerceptionMolfile, nativeSingleBondGraphMetadata, refreshNativeSingleBondGraph, stereoPerceptionMolfile
} from "@chemdraft/document-workflow-core";
import * as OCL from "@chemdraft/ocl-adapter";
import { ensureRdkit, resetRdkitForTesting } from "@chemdraft/rdkit-adapter";
import { computeStructureIdentifiers } from "@chemdraft/rdkit-adapter/identifiers";
import { installRealRdkitModuleLoader } from "@chemdraft/rdkit-adapter/testing";
import { documentSummary } from "./assistant/documentSummary";
import { getStructure } from "./assistant/tools/read";
import { testContext } from "./assistant/tools/testContext";
import { inspectStructureOffThread } from "./depiction2d/identityClient";
import { applyNativeBondDisplayStyleTarget, copyAsMolfileForExport, copyAsSmiles } from "./documentWorkflow";
import { prepareSpin3dFlatten, unrepresentableStereoNote } from "./model3d/drawView";
import { loadStereoEngine, stereoReadoutLabel, type StereoEngine } from "./stereoReadout";

vi.mock("./rdkitWasmLoader", () => ({ registerRdkitWasmLoader: vi.fn() }));
let engine: StereoEngine;
beforeAll(async () => { installRealRdkitModuleLoader(); await ensureRdkit(); engine = await loadStereoEngine(); });
afterAll(() => resetRdkitForTesting());

const atom = (id: string, element: string, x: number, y: number, extra: Partial<MoleculeAtom> = {}): MoleculeAtom =>
  ({ id, element, x, y, formalCharge: 0, ...extra });
const bond = (id: string, fromAtomId: string, toAtomId: string, order: MoleculeBond["order"] = "single",
  display?: MoleculeBond["display"]): MoleculeBond => ({ id, fromAtomId, toAtomId, order, ...(display ? { display } : {}) });
/** The label as typed (`labelLiteral`, as the label editor stores it), or the element itself, as a molfile gives it. */
const labelAtom = (id: string, label: string, typed: boolean, x: number, y: number) =>
  atom(id, label, x, y, typed ? { labelLiteral: true } : {});

function documentOf(atoms: MoleculeAtom[], bonds: MoleculeBond[]): ChemDraftDocument {
  const base: MoleculeObject = { id: "mol", type: "molecule", x: 100, y: 100, width: 200, height: 100, rotation: 0, style: {},
    structureFormat: "smiles", structure: "", superatoms: [], rGroups: [], atoms, bonds, chemistry: nativeSingleBondGraphMetadata(atoms, bonds) };
  const document = applyPatch(createEmptyDocument({ title: "labels", now: "2026-12-29T00:00:00.000Z" }),
    { op: "addObject", pageId: "page_001", object: refreshNativeSingleBondGraph(base, atoms, bonds) });
  return { ...document, selection: { pageId: "page_001", objectIds: ["mol"] } };
}
const moleculeOf = (document: ChemDraftDocument) =>
  document.pages[0]!.objects.find((object): object is MoleculeObject => object.type === "molecule")!;

/**
 * A centre drawn as a Y: methyl upper left, chlorine upper right, the label below on a wedge toward the reader, its H
 * behind. From the front Cl, then the label, then CH3 run clockwise: R where Cl outranks the label (acetyl, propyl and
 * tosyl attach by C, C and S), S where the label outranks Cl (actinium, praseodymium).
 */
const centre = (label: string, typed: boolean) => documentOf(
  [atom("c", "C", 100, 100), atom("m", "C", 65.36, 80), atom("cl", "Cl", 134.64, 80), labelAtom("x", label, typed, 100, 140)],
  [bond("m-c", "m", "c"), bond("c-cl", "c", "cl"), bond("c-x", "c", "x", "single", { bondStyle: "wedge" })]);
/**
 * CH3–CH=C(Cl)(label), the methyl above, Cl below and the label above on the far end: E where Cl outranks the label (it
 * is across from the methyl), Z where the label outranks Cl.
 */
const alkene = (label: string, typed: boolean) => documentOf(
  [atom("c1", "C", 60, 60), atom("c2", "C", 100, 100), atom("c3", "C", 160, 100), labelAtom("x", label, typed, 200, 60),
    atom("cl", "Cl", 200, 140)],
  [bond("b1", "c1", "c2"), bond("b2", "c2", "c3", "double"), bond("b3", "c3", "x"), bond("b4", "c3", "cl")]);
/** A centre with a methyl (its bond drawn from the methyl), the typed label, its H and `fourth` below it. */
const besideTyped = (label: string, fourth: { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }) => documentOf(
  [atom("c", "C", 100, 100), atom("m", "C", 60, 100), labelAtom("x", label, true, 140, 100), ...fourth.atoms],
  [bond("m-c", "m", "c"), bond("c-x", "c", "x"), bond("c-y", "c", "y"), ...fourth.bonds]);
/** The element itself, or the group the label names drawn out atom by atom, from atom "y" below the centre. */
const element = (label: string) => ({ atoms: [labelAtom("y", label, false, 100, 140)], bonds: [] });
const DRAWN_OUT: Readonly<Record<string, { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }>> = {
  Ac: { atoms: [atom("y", "C", 100, 140), atom("o", "O", 130, 160), atom("y2", "C", 70, 160)],
    bonds: [bond("y-o", "y", "o", "double"), bond("y-y2", "y", "y2")] },
  Pr: { atoms: [atom("y", "C", 100, 140), atom("y2", "C", 130, 160), atom("y3", "C", 130, 200)],
    bonds: [bond("y-y2", "y", "y2"), bond("y2-y3", "y2", "y3")] },
  Ts: { atoms: [atom("y", "S", 100, 140), atom("o1", "O", 130, 150), atom("o2", "O", 70, 150),
    ...[[100, 180], [125, 195], [125, 225], [100, 240], [75, 225], [75, 195]].map(([x, y], index) => atom(`r${index}`, "C", x!, y!)),
    atom("me", "C", 100, 270)],
  bonds: [bond("y-o1", "y", "o1", "double"), bond("y-o2", "y", "o2", "double"), bond("y-r0", "y", "r0"),
    ...[0, 1, 2, 3, 4, 5].map((index) => bond(`ring${index}`, `r${index}`, `r${(index + 1) % 6}`, index % 2 ? "double" : "single")),
    bond("r3-me", "r3", "me")] }
};
/** Hand-written: the typed group beside the same group drawn out, a molecule with no stereocentre. */
const TWINS: Readonly<Record<string, string>> = {
  Ac: "CC(C(C)=O)C(C)=O", Pr: "CCCC(C)CCC", Ts: "CC(S(=O)(=O)c1ccc(C)cc1)S(=O)(=O)c1ccc(C)cc1"
};

/** Hand-written: what each drawing means, with its formula. */
const MEANT: Readonly<Record<string, { centre: string; centreFormula: string; alkene: string; alkeneFormula: string }>> = {
  "typed Ac": { centre: "C[C@@H](Cl)C(C)=O", centreFormula: "C4H7ClO", alkene: "C/C=C(/Cl)C(C)=O", alkeneFormula: "C5H7ClO" },
  "typed Pr": { centre: "C[C@@H](Cl)CCC", centreFormula: "C5H11Cl", alkene: "C/C=C(/Cl)CCC", alkeneFormula: "C6H11Cl" },
  "typed Ts": { centre: "C[C@@H](Cl)S(=O)(=O)c1ccc(C)cc1", centreFormula: "C9H11ClO2S",
    alkene: "C/C=C(/Cl)S(=O)(=O)c1ccc(C)cc1", alkeneFormula: "C10H11ClO2S" },
  "element Ac": { centre: "C[C@@H](Cl)[Ac]", centreFormula: "C2H4AcCl", alkene: "C/C=C(/Cl)[Ac]", alkeneFormula: "C3H4AcCl" },
  "element Pr": { centre: "C[C@@H](Cl)[Pr]", centreFormula: "C2H4ClPr", alkene: "C/C=C(/Cl)[Pr]", alkeneFormula: "C3H4ClPr" }
};
const CASES = [["Ac", true, "R", "E"], ["Pr", true, "R", "E"], ["Ts", true, "R", "E"], ["Ac", false, "S", "Z"], ["Pr", false, "S", "Z"]] as const;

/** RDKit's CIP labels of a structure: an engine apart from the menu's OpenChemLib. */
async function cipOf(structure: string): Promise<{ atoms: string[]; bonds: string[] }> {
  const rdkit = await ensureRdkit();
  const mol = rdkit.get_mol(structure)! as unknown as { get_stereo_tags(): string; delete(): void };
  try {
    const tags = JSON.parse(mol.get_stereo_tags()) as { CIP_atoms?: [number, string][]; CIP_bonds?: [number, number, string][] };
    return { atoms: (tags.CIP_atoms ?? []).map(([, label]) => label.replace(/[()]/g, "")),
      bonds: (tags.CIP_bonds ?? []).map(([, , label]) => label.replace(/[()]/g, "")) };
  } finally {
    mol.delete();
  }
}
const { perceiveStereoCentersFromMolfile } = OCL;
const canonical = async (structure: string) => (await computeStructureIdentifiers(structure))!.smiles!;
/** RDKit writes a carbon bonded to a metal in brackets ("[C]"); the same atoms either way. */
const sameAtoms = (smiles: string) => smiles.replace(/\[C\]/g, "C");

/** Every reader the user or an agent asks for this molecule's chemistry, read as the app reads it. */
async function readers(document: ChemDraftDocument, target: { atomId: string } | { bondId: string }) {
  const { context } = testContext();
  const asked = { ...context, getDocument: () => document, getSelectionAtSend: () => ["mol"], chemistry: { ...context.chemistry,
    inspectStructure: (format: "smiles" | "molfile", value: string) => inspectStructureOffThread(format, value) } } as typeof context;
  const summary = (await documentSummary(asked)).objects.find(({ id }) => id === "mol")!;
  const smiles = await getStructure(asked, { objectId: "mol", format: "smiles" });
  const molfile = await getStructure(asked, { objectId: "mol", format: "molfile" });
  return {
    copy: (await copyAsSmiles(document))!,
    copyMol: await canonical((await copyAsMolfileForExport(document, "v2000"))!),
    menu: stereoReadoutLabel({ molecule: moleculeOf(document), ...target } as Parameters<typeof stereoReadoutLabel>[0], engine),
    summary: { smiles: summary.smiles as string, formula: summary.formula as string },
    getStructureSmiles: smiles.structure,
    getStructureMolfile: await canonical(molfile.structure),
    molfileText: molfile.structure
  };
}

/** The bond's direction after the Wavy style, as the app's command decides it. */
function wavyFrom(document: ChemDraftDocument, bondId: string): string {
  const { fromAtomId, toAtomId } = moleculeOf(document).bonds.find((candidate) => candidate.id === bondId)!;
  const styled = applyNativeBondDisplayStyleTarget(document, { objectId: "mol", kind: "bond", bondId, fromAtomId, toAtomId, distanceToPointer: 0 },
    "wavy", perceiveStereoCentersFromMolfile);
  return moleculeOf(styled).bonds.find((candidate) => candidate.id === bondId)!.fromAtomId;
}

describe.each(CASES)("%s (typed: %s)", (label, typed, rs, ez) => {
  const name = `${typed ? "typed" : "element"} ${label}`, meant = MEANT[name]!;

  it(`on a wedged stereocentre reads ${rs} in every reader, as Copy As SMILES writes it`, async () => {
    expect((await cipOf(meant.centre)).atoms).toEqual([rs]);
    const read = await readers(centre(label, typed), { atomId: "c" });
    expect(sameAtoms(read.copy)).toBe(sameAtoms(await canonical(meant.centre)));
    expect(read.menu).toBe(`Stereocenter: ${rs}`);
    expect((await cipOf(read.copy)).atoms).toEqual([rs]);
    expect(read.summary).toEqual({ smiles: read.copy, formula: meant.centreFormula });
    expect(read.getStructureSmiles).toBe(read.copy);
    expect(read.getStructureMolfile).toBe(read.copy);
    expect(read.copyMol).toBe(read.copy);
    // The molfile an agent gets spells the group's atoms, or the element, never the other.
    if (typed) expect(read.molfileText).not.toMatch(/ (Ac|Pr|Ts) {1,2}\d/);
    else expect(read.molfileText).toMatch(new RegExp(` ${label} {1,2}\\d`));
    // The wavy end: the centre is a stereocentre in every reading, so the narrow end goes there.
    expect(wavyFrom(centre(label, typed), "m-c")).toBe("c");
  }, 30_000);

  it(`next to an alkene reads ${ez} in every reader, as Copy As SMILES writes it`, async () => {
    expect((await cipOf(meant.alkene)).bonds).toEqual([ez]);
    const read = await readers(alkene(label, typed), { bondId: "b2" });
    expect(sameAtoms(read.copy)).toBe(sameAtoms(await canonical(meant.alkene)));
    expect(read.menu).toBe(`Double bond: ${ez}`);
    expect((await cipOf(read.copy)).bonds).toEqual([ez]);
    expect(read.summary).toEqual({ smiles: read.copy, formula: meant.alkeneFormula });
    expect(read.getStructureSmiles).toBe(read.copy);
    expect(read.getStructureMolfile).toBe(read.copy);
    expect(read.copyMol).toBe(read.copy);
    // Neither end of the bond to the label is a stereocentre, so the wavy bond keeps its drawn direction.
    expect(wavyFrom(alkene(label, typed), "b3")).toBe("c3");
  }, 30_000);
});

describe.each(["Ac", "Pr", "Ts"] as const)("a wavy bond at a centre bearing a typed %s", (label) => {
  const wedgedBelow = (document: ChemDraftDocument) => documentOf(moleculeOf(document).atoms, moleculeOf(document).bonds
    .map((candidate) => candidate.id === "c-y" ? { ...candidate, display: { bondStyle: "wedge" as const } } : candidate));

  it("keeps its drawn direction beside the same group drawn out, which makes no centre in any reader", async () => {
    const document = besideTyped(label, DRAWN_OUT[label]!);
    expect(wavyFrom(document, "m-c")).toBe("m");
    // The R-group spelling writes the typed label as the element its letters spell, which would make a centre here.
    expect(perceiveStereoCentersFromMolfile(stereoPerceptionMolfile(moleculeOf(document)))[0]!.isStereoCenter).toBe(true);
    const read = await readers(wedgedBelow(document), { atomId: "c" });
    expect(read.copy).toBe(await canonical(TWINS[label]!));
    expect(read.menu).toBeUndefined();
    expect((await cipOf(read.copy)).atoms).toEqual([]);
    expect([read.summary.smiles, read.getStructureSmiles, read.getStructureMolfile]).toEqual([read.copy, read.copy, read.copy]);
  }, 30_000);

  it("puts its narrow end at the centre beside the element itself, as every reader of that centre names it", async () => {
    const document = besideTyped(label, element(label));
    expect(perceiveStereoCentersFromMolfile(liveStereoPerceptionMolfile(moleculeOf(document)).molfile)[0]!.isStereoCenter).toBe(true);
    expect(wavyFrom(document, "m-c")).toBe("c");
    const read = await readers(wedgedBelow(document), { atomId: "c" });
    expect(read.copy).toContain(`[${label}]`);
    const [named] = (await cipOf(read.copy)).atoms;
    expect(named).toMatch(/^[RS]$/);
    expect(read.menu).toBe(`Stereocenter: ${named}`);
    expect([read.summary.smiles, read.getStructureSmiles, read.getStructureMolfile]).toEqual([read.copy, read.copy, read.copy]);
  }, 30_000);

  it("leaves it be beside two atoms of the element, which make no centre", () => {
    const document = documentOf([atom("c", "C", 100, 100), atom("m", "C", 60, 100), labelAtom("x", label, false, 140, 100),
      labelAtom("y", label, false, 100, 140)], [bond("m-c", "m", "c"), bond("c-x", "c", "x"), bond("c-y", "c", "y")]);
    expect(wavyFrom(document, "m-c")).toBe("m");
  });
});

/**
 * C(typed label)(second)=C=C(CH3)(Cl): an allene whose first end carries the typed label and `second`. It has an axis only
 * where those two are different groups.
 */
const allene = (label: string, second: { atoms: MoleculeAtom[]; bonds: MoleculeBond[] }) => moleculeOf(documentOf(
  [atom("c", "C", 100, 100), labelAtom("x", label, true, 80, 65), atom("d", "C", 140, 100), atom("e", "C", 180, 100),
    atom("m", "C", 200, 65), atom("cl", "Cl", 200, 135), ...second.atoms],
  [bond("c-x", "c", "x"), bond("c-y", "c", "y"), bond("c-d", "c", "d", "double"), bond("d-e", "d", "e", "double"),
    bond("e-m", "e", "m"), bond("e-cl", "e", "cl"), ...second.bonds]));

describe.each(["Ac", "Pr", "Ts"] as const)("the axis Spin 3D and Draw 3D View name to the user, beside a typed %s", (label) => {
  it("is none where the same group stands drawn out on the same end, which the pseudo-atom spelling called an axis", () => {
    const molecule = allene(label, DRAWN_OUT[label]!);
    expect(OCL.perceiveUnrepresentableStereo(stereoPerceptionMolfile(molecule)).alleneAtoms).toHaveLength(1);
    const prepared = prepareSpin3dFlatten(molecule, OCL);
    expect(prepared.unrepresentableStereoKinds).toEqual([]);
    expect(unrepresentableStereoNote(prepared.unrepresentableStereoKinds)).toBeUndefined();
  });

  it("is the allene where the two groups differ, or the second is the element itself", () => {
    for (const second of [element(label), { atoms: [atom("y", "F", 80, 135)], bonds: [] }]) {
      expect(prepareSpin3dFlatten(allene(label, second), OCL).unrepresentableStereoKinds).toEqual(["allene"]);
    }
  });

  it("leaves the flatten's own centres on one position per drawn atom, as its before and after are compared", () => {
    const molecule = moleculeOf(centre(label, true));
    const perAtom = perceiveStereoCentersFromMolfile(stereoPerceptionMolfile(molecule));
    expect(perAtom).toHaveLength(molecule.atoms.length);
    expect(prepareSpin3dFlatten(molecule, OCL).stereoCenterAtomIds).toEqual(new Set(["c"]));
  });
});

// A typed "Ac" beside a label that names its hydrogens and carries a radical ("CH2•", "CH3•"): Copy As writes that label
// as a placeholder and says so, since its stated hydrogen count can't be kept beside the radical. The assistant's readers
// follow the same rule: never a bare carbon radical, and never closed-shell acetone, without a word.
describe.each(["CH2", "CH3"])("a typed Ac bonded to a literal %s label carrying one radical", (label) => {
  const radical = () => documentOf([atom("r", label, 60, 100, { labelLiteral: true, markRadicals: 1 }), labelAtom("x", "Ac", true, 100, 100)],
    [bond("r-x", "r", "x")]);

  it("is answered by the assistant as Copy As answers it, or refused with the reason", async () => {
    const document = radical();
    const copyWarnings: string[] = [];
    expect(await copyAsSmiles(document, copyWarnings)).toBe("[*]C(C)=O");
    expect(copyWarnings.join(" ")).toMatch(/radical/);

    const { context } = testContext();
    const asked = { ...context, getDocument: () => document, getSelectionAtSend: () => ["mol"], chemistry: { ...context.chemistry,
      inspectStructure: (format: "smiles" | "molfile", value: string) => inspectStructureOffThread(format, value) } } as typeof context;

    const summary = (await documentSummary(asked)).objects.find(({ id }) => id === "mol")!;
    expect(summary).not.toHaveProperty("smiles");
    expect(summary).not.toHaveProperty("formula");
    expect((summary.warnings as string[]).join(" ")).toContain("radical electrons");

    await expect(getStructure(asked, { objectId: "mol", format: "smiles" })).rejects.toThrow("radical electrons");

    const molfile = await getStructure(asked, { objectId: "mol", format: "molfile" });
    expect(molfile.structure).toContain("R#");
    expect(molfile.warnings.join(" ")).toContain("radical electrons");
    // The assistant's spelling of a placeholder is a numbered R-group, as for any label it cannot write as atoms.
    expect(await canonical(molfile.structure)).toBe("[1*]C(C)=O");
  }, 30_000);
});
