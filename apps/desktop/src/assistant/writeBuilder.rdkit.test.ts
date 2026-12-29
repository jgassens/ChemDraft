import { beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatch, createEmptyDocument, type DocumentPatch } from "@chemdraft/chem-core";
import { installNodeRdkitModuleLoader } from "@chemdraft/rdkit-adapter/node";
import { createReactionProductAligner } from "@chemdraft/rdkit-adapter/depiction";
import { ensureRdkit, generateSmiles2DMolfile } from "../../../../packages/rdkit-adapter/src/conformer";
import {
  chemicalIdentityMolfile, createSmilesMolecule, inspectHydrogenNormalizedIdentity, pastedStructureDepictionFromMolfile
} from "@chemdraft/document-workflow-core";
import { callAssistantTool } from "./assistantTools";
import { isotopeInsertSmiles, isotopeReactions, expectIsotopeGraph } from
  "../../../../packages/document-workflow-core/test/isotopeInsertFixtures";
import { buildInsertStructures, inspectMolecule } from "./writeBuilder";
import { verifyNormalizedAssistantWrite } from "./normalizedWrite";
import { testContext } from "./tools/testContext";
import type { AssistantToolContext } from "./AssistantToolContext";
import { depictSmilesForPaste } from "../smilesListPaste";
import { inspectStructureInWorker } from "../depiction2d/identityInspect";

beforeAll(() => installNodeRdkitModuleLoader());
function realContext(selected = true): AssistantToolContext {
  const { context } = testContext(selected);
  context.chemistry.inspectStructure = async (_format, value, stereoReference) => {
    const rdkit = await ensureRdkit();
    const mol = rdkit.get_mol(value, JSON.stringify({ removeHs: false })) as {
      get_smiles(): string; get_json(): string; delete(): void
    } | null;
    if (!mol) return { valid: false, reason: "RDKit could not parse the structure" };
    try {
      const graph = JSON.parse(mol.get_json()) as { defaults?: { atom?: { z?: number } }; molecules: { atoms: { z?: number }[] }[] };
      const defaultZ = graph.defaults?.atom?.z ?? 6;
      const identity = inspectHydrogenNormalizedIdentity(rdkit, value, stereoReference);
      if (!identity.valid) return identity;
      return { valid: true, canonicalSmiles: mol.get_smiles(), identitySmiles: identity.canonicalSmiles,
        identityFacts: identity.facts,
        formula: "test-only", warnings: [],
        heavyAtoms: graph.molecules.reduce((sum, molecule) => sum + molecule.atoms.filter(atom => (atom.z ?? defaultZ) !== 1).length, 0) };
    } finally { mol.delete(); }
  };
  context.chemistry.structureFromSmiles = async ({ smiles }) => ({ available: true, built: true,
    object: createSmilesMolecule(context.getDocument()!, { x: 200, y: 200 },
      pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(smiles)), smiles)
  });
  return context;
}
// The production inspection (worker code, run in-process) reports the formula and total charge the
// balance check parses. Each case only warns if that real formula was read, so a changed formula
// format fails here instead of silencing the check.
describe("insert_reaction balance warning on real engine formulas", () => {
  const noArrowText = "A reactant may be missing, a second equivalent may be needed, or a structure is wrong.";
  async function warnings(input: { reactants: string[]; products: string[] }) {
    const context = realContext(false);
    context.getDocument()!.pages[0]!.objects = [];
    context.confirmPageGrowth = async () => true;
    context.chemistry.inspectStructure = async (_format, value, stereoReference) =>
      inspectStructureInWorker(await ensureRdkit(), value, stereoReference, "writeIdentity");
    const result = await callAssistantTool(context, "insert_reaction", input);
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (result.structuredContent?.warnings as string[]).filter(warning => !warning.startsWith("Shared-core"));
  }
  it.each([
    ["an isotope label", { reactants: ["[13CH3]O"], products: ["[13CH3]OC"] }, `The products have 1 more C than the drawn reactants. ${noArrowText}`],
    ["a deuterium label", { reactants: ["[2H]C([2H])([2H])O"], products: ["[2H]C([2H])([2H])OC"] }, `The products have 1 more C than the drawn reactants. ${noArrowText}`],
    ["a salt drawn as two parts", { reactants: ["[Na+].[OH-]"], products: ["[Na+].[Cl-]"] }, `The products have 1 more Cl than the drawn reactants. ${noArrowText}`],
    ["a formula without carbon (HCl)", { reactants: ["C=C", "Cl"], products: ["ClCCCl"] }, `The products have 1 more Cl than the drawn reactants. ${noArrowText}`],
    ["a charged species", { reactants: ["CC(=O)O"], products: ["CC(=O)[O-]"] },
      "Both sides have the same heavy atoms, but the products have 1 fewer H and a total charge of −1 instead of 0. Nothing on the arrow explains this."]
  ])("reads %s", async (_name, input, expected) => {
    expect(await warnings(input)).toEqual([expected]);
  });
  it("stays silent for a balanced salt, HCl and charged reaction", async () => {
    expect(await warnings({ reactants: ["CC(=O)[O-].[Na+]", "Cl"], products: ["CC(=O)O", "[Na+].[Cl-]"] })).toEqual([]);
  });
});

describe("RDKit assistant write identity", () => {
  it("inserts a reaction with aligned shared rings and unchanged canonical identities", async () => {
    const context = realContext(false);
    context.getDocument()!.pages[0]!.objects = [];
    context.confirmPageGrowth = async () => true;
    context.chemistry.reactionProductAligner = createReactionProductAligner;
    const reactant = "OC(=O)c1ccccc1O", product = "CC(=O)Oc1ccccc1C(=O)O";
    const result = await callAssistantTool(context, "insert_reaction", { reactants: [reactant], products: [product] });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const molecules = context.getDocument()!.pages[0]!.objects.filter(o => o.type === "molecule");
    expect(molecules).toHaveLength(2);
    const rdkit = await ensureRdkit();
    const query = rdkit.get_mol(reactant)!;
    const points: { x: number; y: number }[][] = [];
    for (const [i, molecule] of molecules.entries()) {
      const drawn = rdkit.get_mol(chemicalIdentityMolfile(molecule))!;
      const source = rdkit.get_mol([reactant, product][i]!)!;
      try {
        expect(drawn.get_smiles!()).toBe(source.get_smiles!());
        const matcher = drawn as typeof drawn & { get_substruct_match(query: unknown): string };
        const indices = (JSON.parse(matcher.get_substruct_match(query)) as { atoms: number[] }).atoms.slice(3, 9);
        expect(indices).toHaveLength(6);
        points.push(indices.map(index => molecule.atoms[index]!));
      } finally { drawn.delete(); source.delete(); }
    }
    query.delete();
    const deltas = points[0]!.map((p, i) => ({ x: points[1]![i]!.x - p.x, y: points[1]![i]!.y - p.y }));
    const dx = deltas.reduce((sum, p) => sum + p.x, 0) / 6, dy = deltas.reduce((sum, p) => sum + p.y, 0) / 6;
    expect(Math.sqrt(deltas.reduce((sum, p) => sum + (p.x - dx) ** 2 + (p.y - dy) ** 2, 0) / 6)).toBeLessThan(0.15);
  });

  it.each(["[Na+].[OH-]", "C[Mg]Br", "O"])("keeps condensed scheme identity through normalized writes: %s", async smiles => {
    const context = realContext(false);
    context.getDocument()!.pages[0]!.objects = [];
    context.confirmPageGrowth = async () => true;
    const write = context.write;
    context.write = async (patch, signal, check, expected) => {
      const before = context.getDocument()!;
      const patched = applyPatch(before, patch);
      await verifyNormalizedAssistantWrite(context, before, patched,
        new Set(patched.pages.flatMap(page => page.objects.map(object => object.id))), expected);
      return write(patch, signal, check, expected);
    };
    const result = await callAssistantTool(context, "insert_reaction", { reactants: [smiles], products: [smiles] });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
  });
  it.each([
    ["F[C@](Cl)=C=C(Br)I", "allene (axial)"],
    ["F[C@@](Cl)=C=C(Br)I", "allene (axial)"],
    ["N[Pt@SP1](N)(Cl)Cl", "square-planar"]
  ])("refuses unverifiable stereo before building or writing: %s", async (smiles, kind) => {
    const context = realContext(false);
    await expect(buildInsertStructures(context, { items: [{ kind: "molecule", smiles }] }))
      .rejects.toThrow(`${kind} stereochemistry cannot be verified or drawn`);
    expect(context.write).not.toHaveBeenCalled();
  });

  // A mapped SMILES is drawn as atoms with no map field, so the legacy assistant route's identity check
  // refuses it; the refusal names atom maps rather than a generic identity change (1.2.3 re-review).
  it.each(["[CH3:1]/[CH:2]=[CH:3]/[CH3:4]", "[CH3:1][C:2](=[O:3])[OH:4]"])("refuses a mapped SMILES insert, naming atom maps: %s", async smiles => {
    const context = realContext(false);
    context.getDocument()!.pages[0]!.objects = [];
    context.chemistry.structureFromSmiles = async ({ smiles }) => {
      const parsed = (await depictSmilesForPaste(smiles))!;
      return { available: true, built: true, object: createSmilesMolecule(
        context.getDocument()!, { x: 200, y: 200 }, parsed.depiction, smiles) };
    };
    const write = context.write;
    context.write = async (patch, signal, check, expected) => {
      const before = context.getDocument()!;
      await verifyNormalizedAssistantWrite(context, before, applyPatch(before, patch), new Set(expected?.keys()), expected);
      return write(patch, signal, check, expected);
    };
    const result = await callAssistantTool(context, "insert_structures", { items: [{ kind: "molecule", smiles }] });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("(atom-map numbers, which ChemDraft does not keep yet)");
    expect(context.getDocument()!.pages[0]!.objects.filter(object => object.type === "molecule")).toEqual([]);
  });

  it.each(["C[C@H](C)C", "[C@H](F)(F)F", "C[C@H](O)CC"])(
    "allows harmless chirality marks and ordinary stereocentres: %s", async smiles => {
      const result = await callAssistantTool(realContext(false), "insert_structures", {
        items: [{ kind: "molecule", smiles }]
      });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
    });

  it.each(["CC=CC", "CC(C)=CCCC(C)=CC=O", "[2H]C=Cc1ccccc1"])(
    "accepts input-unspecified E/Z during preparation and normalized commit: %s", async smiles => {
      const context = realContext(false);
      context.getDocument()!.pages[0]!.objects = [];
      context.chemistry.structureFromSmiles = async ({ smiles }) => {
        const parsed = (await depictSmilesForPaste(smiles))!;
        return { available: true, built: true, object: createSmilesMolecule(
          context.getDocument()!, { x: 200, y: 200 }, parsed.depiction, smiles) };
      };
      const write = context.write;
      context.write = async (patch, signal, check, expected) => {
        const before = context.getDocument()!;
        const patched = applyPatch(before, patch);
        await verifyNormalizedAssistantWrite(context, before, patched, new Set(expected?.keys()), expected);
        return write(patch, signal, check, expected);
      };
      const result = await callAssistantTool(context, "insert_structures", {
        items: [{ kind: "molecule", smiles }]
      });
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      expect(write).toHaveBeenCalledTimes(1);
    });

  it("canonicalizes the actual inserted native graph to the input SMILES", async () => {
    const context = realContext(false);
    const result = await callAssistantTool(context, "insert_structures", { items: [{ kind: "molecule", smiles: "OC(C)=O" }] });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const ids = result.structuredContent!.objectIds as string[];
    const object = context.getDocument()!.pages[0]!.objects.find(object => ids.includes(object.id))!;
    if (object.type !== "molecule") throw new Error("expected molecule");
    const source = await context.chemistry.inspectStructure("smiles", "OC(C)=O");
    expect(source.valid).toBe(true);
    expect((await inspectMolecule(context, object)).canonicalSmiles).toBe(source.valid ? source.canonicalSmiles : "");
  });
  it("rejects a depiction with a different canonical identity", async () => {
    const context = realContext();
    const original = context.chemistry.structureFromSmiles;
    context.chemistry.structureFromSmiles = () => original({ smiles: "CC" });
    await expect(buildInsertStructures(context, { items: [{ kind: "molecule", smiles: "CO" }] })).rejects.toThrow("Canonical SMILES mismatch");
    expect(context.write).not.toHaveBeenCalled();
  });
  it.each([
    ["[2H]CO", "CO"], ["[3H]CO", "CO"], ["[1H]CO", "CO"], ["[13CH3]O", "CO"],
    ["N[C@@H](C)C(=O)O", "NC(C)C(=O)O"], ["F/C=C/F", "F/C=C\\F"],
    ["[NH3+]CC(=O)[O-]", "NCC(=O)O"], ["CCO", "CO"]
  ])("refuses identity loss during preparation and commit: %s", async (smiles, changed) => {
    const context = realContext(false);
    const original = context.chemistry.structureFromSmiles;
    context.chemistry.structureFromSmiles = () => original({ smiles: changed });
    await expect(buildInsertStructures(context, { items: [{ kind: "molecule", smiles }] }))
      .rejects.toThrow("Canonical SMILES mismatch");
    expect(context.write).not.toHaveBeenCalled();

    const before = createEmptyDocument();
    const molecule = createSmilesMolecule(before, { x: 200, y: 200 },
      pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(changed)), changed);
    const patched = applyPatch(before, { op: "addObject", pageId: before.pages[0]!.id, object: molecule });
    await expect(verifyNormalizedAssistantWrite(context, before, patched, new Set([molecule.id]),
      new Map([[molecule.id, smiles]]))).rejects.toThrow("canonical isomeric SMILES or atom count");
  });
  it("rejects more than 500 heavy atoms before depiction", async () => {
    const context = realContext();
    const result = await callAssistantTool(context, "insert_structures", { items: [{ kind: "molecule", smiles: "C".repeat(501) }] });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("500 heavy atom") });
    expect(context.write).not.toHaveBeenCalled();
  });
  it("rejects more than 24 items before chemistry", async () => {
    const context = realContext();
    await expect(buildInsertStructures(context, { items: Array(25).fill({ kind: "molecule", smiles: "CC" }) })).rejects.toThrow();
    expect(context.write).not.toHaveBeenCalled();
  });
  it("keeps the original centre when replacing a selected molecule", async () => {
    const context = realContext();
    const old = context.getDocument()!.pages[0]!.objects[0]!;
    const result = await callAssistantTool(context, "edit_structure", { objectId: old.id, smiles: "CCC" });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const ids = result.structuredContent!.objectIds as string[];
    const edited = context.getDocument()!.pages[0]!.objects.find(object => ids.includes(object.id))!;
    expect(edited.x + edited.width / 2).toBeCloseTo(old.x + old.width / 2);
    expect(edited.y + edited.height / 2).toBeCloseTo(old.y + old.height / 2);
    expect(context.write).toHaveBeenCalledTimes(1);
  });
  it("restyles without changing the atom/bond graph or canonical identity", async () => {
    const context = realContext();
    const old = context.getDocument()!.pages[0]!.objects[0]!;
    const before = structuredClone(old);
    const result = await callAssistantTool(context, "style_objects", { objectIds: [old.id], style: { color: "#345678", strokeWidth: 2 } });
    expect(result.isError).not.toBe(true);
    const after = context.getDocument()!.pages[0]!.objects.find(object => object.id === old.id)!;
    expect({ ...after, style: before.style }).toEqual(before);
    if (old.type !== "molecule" || after.type !== "molecule") throw new Error("expected molecule");
    expect((await inspectMolecule(context, after)).canonicalSmiles).toBe((await inspectMolecule(context, old)).canonicalSmiles);
  });
  it.each(isotopeInsertSmiles)("inserts isotopes successfully: %s", async smiles => {
    const context = realContext(false);
    const result = await callAssistantTool(context, "insert_structures", {
      items: [{ kind: "molecule", smiles }]
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const ids = result.structuredContent!.objectIds as string[];
    const molecule = context.getDocument()!.pages[0]!.objects.find(object => ids.includes(object.id))!;
    if (molecule.type !== "molecule") throw new Error("expected molecule");
    const input = await context.chemistry.inspectStructure("smiles", smiles);
    expect((await inspectMolecule(context, molecule)).canonicalSmiles)
      .toBe(input.valid ? input.canonicalSmiles : "");
    expectIsotopeGraph(molecule, await generateSmiles2DMolfile(smiles));
  });
  it.each(isotopeReactions)("inserts the worked reaction: $products", async reaction => {
    const context = realContext(false);
    context.confirmPageGrowth = async () => true;
    const result = await callAssistantTool(context, "insert_reaction", reaction);
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const ids = result.structuredContent!.objectIds as string[];
    const molecules = context.getDocument()!.pages[0]!.objects.filter(object =>
      object.type === "molecule" && ids.includes(object.id));
    const inputs = [...reaction.reactants, ...reaction.products];
    expect(molecules).toHaveLength(inputs.length);
    for (const [index, molecule] of molecules.entries()) {
      if (molecule.type !== "molecule") throw new Error("expected molecule");
      const input = await context.chemistry.inspectStructure("smiles", inputs[index]!);
      expect((await inspectMolecule(context, molecule)).canonicalSmiles)
        .toBe(input.valid ? input.canonicalSmiles : "");
      expectIsotopeGraph(molecule, await generateSmiles2DMolfile(inputs[index]!));
    }
  });
  it.each(["[CH3]"])("refuses any isotope or radical loss for %s", async smiles => {
    const context = realContext(false);
    const result = await callAssistantTool(context, "insert_structures", { items: [{ kind: "molecule", smiles }] });
    expect(result.isError).toBe(true);
    expect(context.write).not.toHaveBeenCalled();
    expect(result.content[0]).toMatchObject({
      text: expect.stringMatching(/identity|radical|isotope|hydrogen/i)
    });
  });
});


describe("assistant exact rotation identity", () => {
  async function rotationContext(smiles: string[]) {
    const context = realContext(false);
    context.plugin.apiVersion = "^0.1.33";
    let document = context.getDocument()!;
    context.getDocument = () => document;
    const replace = (next: typeof document) => { document = next; };
    const molecules = [];
    for (const [index, source] of smiles.entries()) {
      const created = createSmilesMolecule(context.getDocument()!, { x: 180 + index * 220, y: 240 },
        pastedStructureDepictionFromMolfile(await generateSmiles2DMolfile(source)), source);
      const molecule = { ...created, id: `rotate_${index}` };
      molecules.push(molecule);
      replace(applyPatch(document, { op: "addObject", pageId: document.pages[0]!.id, object: molecule }));
    }
    const ids = molecules.map(molecule => molecule.id);
    context.getSelectionAtSend = () => ids;
    context.write = vi.fn(async (patch: DocumentPatch, _signal, check, expected, dependents = []) => {
      const before = document;
      check?.(before);
      await verifyNormalizedAssistantWrite(context, before, applyPatch(before, patch), new Set([...ids, ...dependents]), expected);
      document = applyPatch(document, patch);
      const leaves = patch.op === "batch" ? patch.patches : [patch];
      return { objectIds: leaves.flatMap(leaf => leaf.op === "addObject" ? [leaf.object.id] :
        leaf.op === "updateObject" || leaf.op === "moveObject" ? [leaf.objectId] : []) };
    });
    return { context, molecules, ids, replace };
  }

  it.each([30, 90, 180, -45])("keeps wedge, E/Z and isotope SMILES identical at %i degrees", async degrees => {
    const { context, molecules, ids } = await rotationContext(["[13CH3][C@@H](N)C(=O)O", "F/C=C/F"]);
    const before = await Promise.all(molecules.map(molecule => inspectMolecule(context, molecule)));
    const wedge = molecules[0]!.bonds.find(bond => bond.display?.bondStyle === "wedge" || bond.display?.bondStyle === "hashed");
    expect(wedge).toBeDefined();
    const result = await callAssistantTool(context, "rotate_objects", { objectIds: ids, degrees });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const rotated = ids.map(id => context.getDocument()!.pages[0]!.objects.find(object => object.id === id)!);
    for (const [index, object] of rotated.entries()) {
      if (object.type !== "molecule") throw new Error("molecule required");
      expect((await inspectMolecule(context, object)).canonicalSmiles).toBe(before[index]!.canonicalSmiles);
      expect(object.atoms.map(atom => [atom.id, atom.isotope, atom.formalCharge]))
        .toEqual(molecules[index]!.atoms.map(atom => [atom.id, atom.isotope, atom.formalCharge]));
      expect(object.rotation).toBe(0);
      expect(object.atoms.map(atom => atom.labelOffset)).toEqual(molecules[index]!.atoms.map(atom => atom.labelOffset));
    }
    const rotatedWedge = rotated[0]!.type === "molecule" && rotated[0]!.bonds.find(bond => bond.id === wedge!.id);
    expect(rotatedWedge && rotatedWedge.display).toEqual(wedge!.display);
  });

  it("rotates a charge with its explicit mark and preserves its chemistry", async () => {
    const { context, molecules, ids, replace } = await rotationContext(["[Na+]"]);
    const molecule = { ...molecules[0]!, atoms: molecules[0]!.atoms.map(atom => ({ ...atom, markCharge: 1 })) };
    replace(applyPatch(context.getDocument()!, { op: "updateObject", objectId: molecule.id, changes: { atoms: molecule.atoms } }));
    const mark = {
      id: "sodium-charge", type: "electron-mark" as const, markKind: "charge" as const, charge: 1,
      anchor: { kind: "atom" as const, objectId: molecule.id, atomId: molecule.atoms[0]!.id }, atomAssociation: "explicit" as const,
      x: molecule.atoms[0]!.x + 12, y: molecule.atoms[0]!.y - 16, width: 12, height: 12, rotation: 0, style: {}
    };
    replace(applyPatch(context.getDocument()!, { op: "addObject", pageId: context.getDocument()!.pages[0]!.id, object: mark }));
    const before = await inspectMolecule(context, molecule);
    const result = await callAssistantTool(context, "rotate_objects", { objectIds: ids, degrees: 90 });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const rotatedMark = context.getDocument()!.pages[0]!.objects.find(object => object.id === mark.id)!;
    expect(rotatedMark).not.toMatchObject({ x: mark.x, y: mark.y });
    const rotatedMolecule = context.getDocument()!.pages[0]!.objects.find(object => object.id === molecule.id)!;
    if (rotatedMolecule.type !== "molecule") throw new Error("molecule required");
    expect((await inspectMolecule(context, rotatedMolecule)).canonicalSmiles).toBe(before.canonicalSmiles);
    expect(context.write).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), undefined, [mark.id]);
  });
});
